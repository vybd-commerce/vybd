import { randomUUID } from "node:crypto";
import { InMemorySpanExporter, type ReadableSpan } from "@opentelemetry/sdk-trace";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import { personCtx } from "@/lib/core/ctx";
import { priceUsd } from "@/lib/core/pricing";
import { withBrand } from "@/lib/core/tenant";
import { initTracing } from "@/lib/core/trace";
import { createBrand } from "@/lib/identity/brands";
import { createApprovalService } from "@/lib/policy/approvals";
import { inlineDispatcher } from "@/lib/runtime/dispatch";
import { createEngine } from "@/lib/runtime/engine";
import { scriptedModel, type ModelAdapter } from "@/lib/runtime/model";
import { createRuntime } from "@/lib/runtime/runs";
import { registry, runner } from "@/lib/system";

/** P0-13 done-when: a trace shows brand, principal, prompt version, tokens incl. cache reads, cost and verdict. */

const exporter = new InMemorySpanExporter();
let stop: () => Promise<void>;

beforeAll(() => {
  stop = initTracing({ exporter });
});
afterAll(async () => {
  await stop();
  await sql.end();
});

/** A scripted model that reports Opus 5.5 usage, so costs are real numbers. */
function pricedModel(turns: Parameters<typeof scriptedModel>[0]): ModelAdapter {
  const inner = scriptedModel(turns);
  return {
    name: "claude-opus-5-5",
    async complete(req) {
      const r = await inner.complete(req);
      return { ...r, model: "claude-opus-5-5", usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0 } };
    },
  };
}

const attr = (s: ReadableSpan, k: string) => s.attributes[k];

describe("pricing", () => {
  it("prices input, output, cache reads and writes per model", () => {
    expect(priceUsd("claude-opus-5-5", { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000 })).toEqual({
      input: 4,
      output: 20,
      cacheRead: 0.2,
      cacheWrite: 5,
      total: 29.2,
    });
    expect(priceUsd("some-unknown-model", { inputTokens: 1, outputTokens: 1 })).toBeNull();
  });
});

describe("a run's trace", () => {
  it("is one trace across a pause, with model, tool and run spans carrying the done-when fields", async () => {
    const [u] = await db.insert(schema.users).values({ email: `tr-${randomUUID()}@test.dev` }).returning();
    const brandId = (await createBrand(u.id, { name: "Rootwell" })).id;
    const owner = personCtx({ brandId, userId: u.id, role: "owner", surface: "web" });
    const agentId = await withBrand({ brandId, userId: u.id }, async (tx) => (await tx.select().from(schema.agents).where(eq(schema.agents.kind, "brand")))[0].id);

    const engine = createEngine({
      model: pricedModel([{ tools: [{ name: "get_brief", input: {} }] }, { tools: [{ name: "update_brief", input: { fields: { goals: "100 orders" } } }] }, { text: "Saved." }]),
      runner,
      registry,
    });
    const runtime = createRuntime({ dispatcher: inlineDispatcher(engine) });
    const approvals = createApprovalService({ runner, onDecided: (e) => runtime.approvalDecided(e) });
    exporter.reset();
    const { runId, conversationId } = await runtime.startRun({ agentId, message: "Set our goal to 100 orders" }, owner);
    const view = await runtime.getRun(runId, owner);
    await approvals.decide((view!.waitingFor as { approvalId: string }).approvalId, "approved", owner);

    const spans = exporter.getFinishedSpans().filter((s) => s.attributes["langfuse.trace.metadata.runId"] === runId);
    const traceId = runId.replace(/-/g, "");
    expect(new Set(spans.map((s) => s.spanContext().traceId))).toEqual(new Set([traceId]));

    // Every span carries the brand, the person and the conversation (Langfuse filters need them on each span).
    for (const s of spans) {
      expect(attr(s, "langfuse.trace.metadata.brandId")).toBe(brandId);
      expect(attr(s, "langfuse.user.id")).toBe(u.id);
      expect(attr(s, "langfuse.session.id")).toBe(conversationId);
    }

    const models = spans.filter((s) => attr(s, "langfuse.observation.type") === "generation");
    expect(models).toHaveLength(3);
    expect(attr(models[0], "langfuse.observation.model.name")).toBe("claude-opus-5-5");
    expect(attr(models[0], "langfuse.version")).toBe("v0.2");
    expect(JSON.parse(attr(models[0], "langfuse.observation.usage_details") as string)).toEqual({
      input: 1000,
      output: 200,
      cache_read_input_tokens: 5000,
      cache_creation_input_tokens: 0,
      total: 6200,
    });
    expect(JSON.parse(attr(models[0], "langfuse.observation.cost_details") as string).total).toBeCloseTo(0.009, 9);

    const tools = spans.filter((s) => attr(s, "langfuse.observation.type") === "tool");
    const byTool = Object.fromEntries(tools.map((s) => [`${attr(s, "langfuse.observation.metadata.tool")}:${attr(s, "langfuse.observation.metadata.status")}`, attr(s, "langfuse.observation.metadata.verdict")]));
    expect(byTool).toMatchObject({ "get_brief:done": "auto", "update_brief:pending_approval": "ask" });

    // The root span: written at the end, with the run's own ids, covering the whole run including the pause.
    const [root] = spans.filter((s) => s.name === "agent.run");
    expect(root.spanContext().spanId).toBe(traceId.slice(0, 16));
    expect(attr(root, "langfuse.trace.name")).toBe("agent run");
    expect(attr(root, "langfuse.observation.metadata.status")).toBe("done");
    expect(JSON.parse(attr(root, "langfuse.observation.cost_details") as string).total).toBeCloseTo(0.027, 9);
    for (const s of spans.filter((x) => x !== root)) expect(s.parentSpanContext?.spanId).toBe(root.spanContext().spanId);

    const [run] = await withBrand({ brandId, userId: u.id }, (tx) => tx.select().from(schema.runs).where(eq(schema.runs.id, runId)));
    expect(Number(run.costUsd)).toBeCloseTo(0.027, 6);
  });

  it("tool calls outside a run (MCP) are traced as their own traces", async () => {
    const [u] = await db.insert(schema.users).values({ email: `tr2-${randomUUID()}@test.dev` }).returning();
    const brandId = (await createBrand(u.id, { name: "Other" })).id;
    exporter.reset();
    await runner.run("get_brief", {}, personCtx({ brandId, userId: u.id, role: "owner", surface: "mcp", scopes: ["brand:read"] }), { idempotencyKey: randomUUID() });
    const [s] = exporter.getFinishedSpans();
    expect(s.name).toBe("tool get_brief");
    expect(s.parentSpanContext).toBeUndefined();
    expect(attr(s, "langfuse.trace.metadata.surface")).toBe("mcp");
  });
});
