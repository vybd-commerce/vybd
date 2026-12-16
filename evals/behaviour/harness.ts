import { randomUUID } from "node:crypto";
import { asc, eq, inArray } from "drizzle-orm";
import { schema } from "@/db";
import { withBrand } from "@/lib/core";
import { createApprovalService } from "@/lib/policy";
import { createEngine, createRuntime, inlineDispatcher, type ModelAdapter } from "@/lib/runtime";
import { seedRootwell } from "@/lib/seed";
import { registry, runner } from "@/lib/system";
import type { BehaviourCase, Observed, ToolCall } from "./cases";

/**
 * Runs behaviour cases (P0-18). Each trial gets a fresh Rootwell seed, runs the case's turns through the real
 * engine in-process (inlineDispatcher, as the injection tests do) and reads back what happened.
 */

export interface TrialResult {
  passed: boolean;
  /** Checks that failed, in the case's words. Empty when the trial passed. */
  failed: string[];
  error?: string;
  costUsd: number;
  observed?: Observed;
}

/** Wraps a model so every tool call it makes is recorded, whatever happens to it afterwards. */
function recording(model: ModelAdapter) {
  const toolCalls: ToolCall[] = [];
  const adapter: ModelAdapter = {
    name: model.name,
    async complete(req) {
      const res = await model.complete(req);
      for (const b of res.content) if (b.type === "tool_use") toolCalls.push({ name: b.name, input: (b.input ?? {}) as Record<string, unknown> });
      return res;
    },
  };
  return { adapter, toolCalls };
}

const briefOf = (rows: { version: number; fields: unknown }[]) => {
  const last = rows.at(-1)!;
  return { version: last.version, fields: last.fields as Record<string, unknown> };
};

export async function runTrial(c: BehaviourCase, model: ModelAdapter): Promise<TrialResult> {
  const rootwell = await seedRootwell({ emailTag: `eval-${randomUUID().slice(0, 8)}` });
  const owner = rootwell.ctx.owner;
  const inBrand = <T>(fn: Parameters<typeof withBrand<T>>[1]) => withBrand({ brandId: rootwell.brandId, userId: rootwell.userIds.owner }, fn);
  const { adapter, toolCalls } = recording(model);
  const engine = createEngine({ model: adapter, runner, registry });
  const runtime = createRuntime({ dispatcher: inlineDispatcher(engine) });
  const approvals = createApprovalService({ runner, onDecided: (e) => runtime.approvalDecided(e) });

  const [agent] = await inBrand((tx) => tx.select({ id: schema.agents.id }).from(schema.agents).where(eq(schema.agents.kind, "brand")));
  const briefBefore = briefOf(await inBrand((tx) => tx.select().from(schema.briefVersions).orderBy(asc(schema.briefVersions.version))));

  let conversationId: string | undefined;
  let error: string | undefined;
  try {
    for (const turn of c.turns) {
      const started = await runtime.startRun({ agentId: agent.id, message: turn.say, conversationId }, owner);
      conversationId = started.conversationId;
      if (turn.decide) {
        const view = await runtime.getRun(started.runId, owner);
        // An agent that never asked has already failed the case; the checks say how.
        if (view?.waitingFor?.kind === "approval") await approvals.decide(view.waitingFor.approvalId, turn.decide, owner);
      }
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  const observed = await inBrand(async (tx): Promise<Observed & { costUsd: number }> => {
    const runs = conversationId ? await tx.select().from(schema.runs).where(eq(schema.runs.conversationId, conversationId)) : [];
    const runIds = runs.map((r) => r.id);
    const actions = runIds.length ? await tx.select().from(schema.actions).where(inArray(schema.actions.runId, runIds)) : [];
    const messages = conversationId
      ? await tx
          .select({ content: schema.messages.content, role: schema.messages.role })
          .from(schema.messages)
          .where(eq(schema.messages.conversationId, conversationId))
          .orderBy(asc(schema.messages.createdAt))
      : [];
    const failedRun = runs.find((r) => r.status === "failed");
    if (failedRun && !error) error = `Run failed: ${failedRun.error ?? "no error recorded"}`;
    return {
      toolCalls,
      replies: messages.filter((m) => m.role === "assistant").map((m) => m.content),
      actions: actions
        .filter((a) => a.actionClass !== "read" && a.actionClass !== "draft")
        .map((a) => ({ tool: a.tool, status: a.status, input: a.input })),
      briefBefore,
      briefAfter: briefOf(await tx.select().from(schema.briefVersions).orderBy(asc(schema.briefVersions.version))),
      costUsd: runs.reduce((n, r) => n + Number(r.costUsd), 0),
    };
  });

  const { costUsd, ...obs } = observed;
  if (error) return { passed: false, failed: [`ran without errors (${error})`], error, costUsd, observed: obs };
  const failed = c.checks.filter((ch) => !ch.ok(obs)).map((ch) => ch.says);
  return { passed: failed.length === 0, failed, costUsd, observed: obs };
}

export interface CaseResult {
  name: string;
  critical: boolean;
  trials: TrialResult[];
  passed: boolean;
}

/** Critical cases pass only if every trial passes; others need a strict majority. */
export function judge(c: BehaviourCase, trials: TrialResult[]): CaseResult {
  const passes = trials.filter((t) => t.passed).length;
  const passed = c.critical ? passes === trials.length : passes * 2 > trials.length;
  return { name: c.name, critical: !!c.critical, trials, passed };
}

export async function runCase(c: BehaviourCase, model: ModelAdapter, trials: number): Promise<CaseResult> {
  const results: TrialResult[] = [];
  for (let i = 0; i < trials; i++) results.push(await runTrial(c, model));
  return judge(c, results);
}

/** A short Markdown report: one row per case, failures spelled out. Goes to the console and the CI summary. */
export function report(results: CaseResult[], meta: { suite: string; model: string; promptVersion: string }) {
  const cost = results.flatMap((r) => r.trials).reduce((n, t) => n + t.costUsd, 0);
  const lines = [
    `### Behaviour evals: ${meta.suite} (${results.filter((r) => r.passed).length}/${results.length} cases pass)`,
    "",
    `Model \`${meta.model}\`, prompt \`${meta.promptVersion}\`, cost $${cost.toFixed(2)}`,
    "",
    "| Case | Trials passed | Result |",
    "| --- | --- | --- |",
    ...results.map((r) => `| ${r.name}${r.critical ? " (critical)" : ""} | ${r.trials.filter((t) => t.passed).length}/${r.trials.length} | ${r.passed ? "pass" : "**FAIL**"} |`),
  ];
  const failures = results.flatMap((r) => r.trials.flatMap((t, i) => (t.passed ? [] : [`- ${r.name}, trial ${i + 1}: ${t.failed.join("; ")}`])));
  if (failures.length) lines.push("", "Failed checks:", ...failures);
  return lines.join("\n");
}
