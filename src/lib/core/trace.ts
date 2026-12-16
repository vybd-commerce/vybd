import { context, ROOT_CONTEXT, SpanStatusCode, trace, TraceFlags, type Attributes, type Context } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  BatchSpanProcessor,
  RandomIdGenerator,
  SimpleSpanProcessor,
  TracerProvider,
  type IdGenerator,
  type SpanExporter,
} from "@opentelemetry/sdk-trace";
import type { Span, SpanAttrs, Tracer } from "@/lib/contracts";

/**
 * M0 tracing: OpenTelemetry spans, exported to Langfuse (P0-13). Without `initTracing()` every span is a
 * no-op, so the web app and tests pay nothing unless tracing is switched on.
 *
 * One run is one trace, even when it pauses for days across several workflows: the trace id is the run id,
 * and the run's root span is written once, when the run ends, covering its whole life. Model and tool spans
 * attach to it as they happen. Spans carry ids, counts and costs, never brand content.
 */

const hex = (uuid: string) => uuid.replace(/-/g, "").toLowerCase();
const runTraceId = (runId: string) => hex(runId);
const runRootSpanId = (runId: string) => hex(runId).slice(0, 16);

/** Lets the root span take the run's ids; every other span gets random ones. */
let forcedIds: { traceId: string; spanId: string } | null = null;
class RunIdGenerator implements IdGenerator {
  private random = new RandomIdGenerator();
  generateTraceId() {
    return forcedIds?.traceId ?? this.random.generateTraceId();
  }
  generateSpanId() {
    return forcedIds?.spanId ?? this.random.generateSpanId();
  }
}

let provider: TracerProvider | null = null;
const otel = () => trace.getTracer("agent-vybd");

/** Attribute names Langfuse maps (langfuse.com/integrations/native/opentelemetry). */
function toAttributes(a: Partial<SpanAttrs>): Attributes {
  const out: Attributes = {};
  const put = (k: string, v: string | number | boolean | undefined) => {
    if (v !== undefined) out[k] = v;
  };
  // Trace-level fields go on every span: Langfuse filters by them only when each span has them.
  put("langfuse.user.id", a.principalId);
  put("langfuse.session.id", a.conversationId ?? a.runId);
  put("langfuse.trace.metadata.brandId", a.brandId);
  put("langfuse.trace.metadata.runId", a.runId);
  put("langfuse.trace.metadata.surface", a.surface);
  put("langfuse.version", a.promptVersion);
  put("langfuse.observation.type", a.type);
  put("langfuse.observation.model.name", a.model);
  put("langfuse.observation.metadata.tool", a.tool);
  put("langfuse.observation.metadata.actionClass", a.actionClass);
  put("langfuse.observation.metadata.verdict", a.verdict);
  put("langfuse.observation.metadata.status", a.status);
  put("langfuse.observation.metadata.promptVersion", a.promptVersion);
  if (a.tainted !== undefined) put("langfuse.observation.metadata.tainted", String(a.tainted));
  if (a.inputTokens !== undefined || a.outputTokens !== undefined) {
    const usage = {
      input: a.inputTokens ?? 0,
      output: a.outputTokens ?? 0,
      cache_read_input_tokens: a.cacheReadTokens ?? 0,
      cache_creation_input_tokens: a.cacheWriteTokens ?? 0,
    };
    out["langfuse.observation.usage_details"] = JSON.stringify({ ...usage, total: usage.input + usage.output + usage.cache_read_input_tokens + usage.cache_creation_input_tokens });
  }
  if (a.costUsd !== undefined) out["langfuse.observation.cost_details"] = JSON.stringify({ total: a.costUsd });
  if (a.status === "failed" || a.status === "blocked") put("langfuse.observation.level", a.status === "failed" ? "ERROR" : "WARNING");
  return out;
}

/** The parent for a run's spans: its root span, which may not be written yet. */
function runParent(runId: string): Context {
  return trace.setSpanContext(ROOT_CONTEXT, {
    traceId: runTraceId(runId),
    spanId: runRootSpanId(runId),
    traceFlags: TraceFlags.SAMPLED,
    isRemote: true,
  });
}

export const tracer: Tracer & {
  /** Writes a run's root span when it ends (done, failed, stopped), from its start to now. */
  recordRun(attrs: SpanAttrs & { runId: string; startedAt: Date; endedAt: Date; name?: string }): void;
} = {
  async span(name, attrs, fn) {
    const active = trace.getSpan(context.active());
    const parent = active ? context.active() : attrs.runId ? runParent(attrs.runId) : ROOT_CONTEXT;
    return otel().startActiveSpan(name, { attributes: toAttributes(attrs) }, parent, async (s) => {
      const handle: Span = { set: (more) => s.setAttributes(toAttributes(more)) };
      try {
        return await fn(handle);
      } catch (err) {
        s.setStatus({ code: SpanStatusCode.ERROR, message: err instanceof Error ? err.message : String(err) });
        s.setAttribute("langfuse.observation.level", "ERROR");
        throw err;
      } finally {
        s.end();
      }
    });
  },

  recordRun({ startedAt, endedAt, name = "agent run", ...attrs }) {
    if (!provider) return;
    forcedIds = { traceId: runTraceId(attrs.runId), spanId: runRootSpanId(attrs.runId) };
    try {
      const s = otel().startSpan("agent.run", { startTime: startedAt, root: true, attributes: { ...toAttributes({ type: "agent", ...attrs }), "langfuse.trace.name": name } }, ROOT_CONTEXT);
      s.end(endedAt);
    } finally {
      forcedIds = null;
    }
  },
};

/**
 * Switches tracing on. With LANGFUSE_BASE_URL and keys set, spans go to Langfuse over OTLP/HTTP;
 * tests pass their own exporter. Returns a function that flushes and stops.
 */
export function initTracing(opts: { exporter?: SpanExporter; service?: string } = {}) {
  const base = process.env.LANGFUSE_BASE_URL?.replace(/\/$/, "");
  const exporter =
    opts.exporter ??
    (base && process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY
      ? new OTLPTraceExporter({
          url: `${base}/api/public/otel/v1/traces`,
          headers: {
            Authorization: `Basic ${Buffer.from(`${process.env.LANGFUSE_PUBLIC_KEY}:${process.env.LANGFUSE_SECRET_KEY}`).toString("base64")}`,
            "x-langfuse-ingestion-version": "4",
          },
        })
      : null);
  if (!exporter || provider) return async () => {};

  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  provider = new TracerProvider({
    resource: resourceFromAttributes({ "service.name": opts.service ?? "agent-vybd" }),
    idGenerator: new RunIdGenerator(),
    spanProcessors: [opts.exporter ? new SimpleSpanProcessor({ exporter }) : new BatchSpanProcessor({ exporter })],
  });
  trace.setGlobalTracerProvider(provider);
  return async () => {
    await provider?.shutdown();
    provider = null;
    trace.disable();
    context.disable();
  };
}

export const tracingEnabled = () => provider !== null;
