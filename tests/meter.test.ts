import { randomUUID } from "node:crypto";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { personCtx } from "@/lib/core/ctx";
import { creditBalance, creditsFor, meter } from "@/lib/core/meter";
import { createToolRunner } from "@/lib/core/runner";
import { withBrand } from "@/lib/core/tenant";
import { appTool, createRegistry } from "@/lib/core/tools";
import { initTracing } from "@/lib/core/trace";
import { createBrand } from "@/lib/identity/brands";
import { createPolicyEngine } from "@/lib/policy/engine";
import { inlineDispatcher } from "@/lib/runtime/dispatch";
import { createEngine } from "@/lib/runtime/engine";
import { scriptedModel, type ModelAdapter } from "@/lib/runtime/model";
import { createRuntime } from "@/lib/runtime/runs";
import { registry, runner } from "@/lib/system";

/** P0-14 done-when: the credit ledger matches the trace's cost for a run within 1%. */

const exporter = new InMemorySpanExporter();
let stop: () => Promise<void>;
beforeAll(() => {
  stop = initTracing({ exporter });
});
afterAll(async () => {
  await stop();
  await sql.end();
});

async function newBrand() {
  const [u] = await db.insert(schema.users).values({ email: `m-${randomUUID()}@test.dev` }).returning();
  const brandId = (await createBrand(u.id, { name: "Rootwell" })).id;
  const owner = personCtx({ brandId, userId: u.id, role: "owner", surface: "web" });
  const inBrand = <T>(fn: Parameters<typeof withBrand<T>>[1]) => withBrand({ brandId, userId: u.id }, fn);
  return { u, brandId, owner, inBrand };
}

/** Plays a script while reporting realistic, different Opus 5.5 usage on each call (incl. cache writes then reads). */
function pricedModel(turns: Parameters<typeof scriptedModel>[0]): ModelAdapter & { calls: number } {
  const inner = scriptedModel(turns);
  const usage = [
    { input_tokens: 2400, output_tokens: 310, cache_read_input_tokens: 0, cache_creation_input_tokens: 4100 },
    { input_tokens: 180, output_tokens: 95, cache_read_input_tokens: 4100, cache_creation_input_tokens: 650 },
    { input_tokens: 220, output_tokens: 640, cache_read_input_tokens: 4750, cache_creation_input_tokens: 0 },
  ];
  const m = {
    name: "claude-opus-5-5",
    calls: 0,
    async complete(req: Parameters<ModelAdapter["complete"]>[0]) {
      const r = await inner.complete(req);
      return { ...r, model: "claude-opus-5-5", usage: usage[m.calls++ % usage.length] };
    },
  };
  return m;
}

describe("metering a run", () => {
  it("charges every model call once, and the ledger matches the trace's cost within 1%", async () => {
    const { brandId, owner, inBrand } = await newBrand();
    const agentId = await inBrand(async (tx) => (await tx.select().from(schema.agents).where(eq(schema.agents.kind, "brand")))[0].id);
    const model = pricedModel([{ tools: [{ name: "get_brand_context", input: {} }] }, { tools: [{ name: "get_brief", input: {} }] }, { text: "Here's where things stand." }]);
    const runtime = createRuntime({ dispatcher: inlineDispatcher(createEngine({ model, runner, registry })) });
    exporter.reset();
    const { runId } = await runtime.startRun({ agentId, message: "Where are we?" }, owner);

    // What Langfuse receives: the cost on each model-call span.
    const traced = exporter
      .getFinishedSpans()
      .filter((s) => s.attributes["langfuse.trace.metadata.runId"] === runId && s.attributes["langfuse.observation.type"] === "generation")
      .reduce((sum, s) => sum + JSON.parse(s.attributes["langfuse.observation.cost_details"] as string).total, 0);

    const { events, ledger, balance, run } = await inBrand(async (tx) => ({
      events: await tx.select().from(schema.usageEvents).where(eq(schema.usageEvents.runId, runId)),
      ledger: await tx.select().from(schema.creditLedger).where(eq(schema.creditLedger.brandId, brandId)),
      balance: await creditBalance(tx, brandId),
      run: (await tx.select().from(schema.runs).where(eq(schema.runs.id, runId)))[0],
    }));
    expect(model.calls).toBe(3);
    expect(events).toHaveLength(3);
    expect(events.map((e) => [e.kind, e.model, e.inputTokens, e.cacheReadTokens, e.cacheWriteTokens])).toEqual([
      ["model", "claude-opus-5-5", 2400, 0, 4100],
      ["model", "claude-opus-5-5", 180, 4100, 650],
      ["model", "claude-opus-5-5", 220, 4750, 0],
    ]);

    const ledgerUsd = -ledger.reduce((sum, l) => sum + Number(l.delta), 0) / 100;
    expect(traced).toBeGreaterThan(0);
    expect(Math.abs(ledgerUsd - traced) / traced).toBeLessThan(0.01);
    expect(Math.abs(Number(run.costUsd) - traced) / traced).toBeLessThan(0.01);
    expect(balance).toBeCloseTo(-ledgerUsd * 100, 4);
    // Every debit points at the usage event it charges for.
    expect(new Set(ledger.map((l) => l.usageEventId))).toEqual(new Set(events.map((e) => e.id)));
  });

  it("a model step that runs twice (DBOS after a crash) charges once", async () => {
    const { brandId, owner, inBrand } = await newBrand();
    const agentId = await inBrand(async (tx) => (await tx.select().from(schema.agents).where(eq(schema.agents.kind, "brand")))[0].id);
    const engine = createEngine({ model: pricedModel([{ text: "Hi." }, { text: "Hi again." }]), runner, registry });
    const idle = createRuntime({ dispatcher: { start: async () => {}, resume: async () => {} } });
    const { runId } = await idle.startRun({ agentId, message: "Hello" }, owner);
    const ids = { runId, brandId, principalId: owner.principalId };
    await engine.steps.begin(ids);
    await engine.steps.modelTurn(ids, 0);
    await engine.steps.modelTurn(ids, 0);
    const events = await inBrand((tx) => tx.select().from(schema.usageEvents).where(eq(schema.usageEvents.runId, runId)));
    expect(events).toHaveLength(1);
  });
});

describe("metering tools", () => {
  const paid = appTool({
    name: "competitor_scan",
    description: "test: a paid instant tool",
    input: z.object({ q: z.string() }),
    output: z.object({ ok: z.boolean() }),
    actionClass: "instant_tool",
    scope: "brand:read",
    estCredits: 5,
    visibility: "brand",
    handler: async () => ({ ok: true }),
  });
  const paidRunner = createToolRunner({ registry: createRegistry([paid]), policy: createPolicyEngine() });

  it("charges a paid tool once when it runs, and not again on a repeated call", async () => {
    const { brandId, owner, inBrand } = await newBrand();
    const key = randomUUID();
    expect((await paidRunner.run("competitor_scan", { q: "planters" }, owner, { idempotencyKey: key })).status).toBe("done");
    expect((await paidRunner.run("competitor_scan", { q: "planters" }, owner, { idempotencyKey: key })).status).toBe("done");
    const { events, balance } = await inBrand(async (tx) => ({
      events: await tx.select().from(schema.usageEvents).where(eq(schema.usageEvents.brandId, brandId)),
      balance: await creditBalance(tx, brandId),
    }));
    expect(events.map((e) => [e.kind, Number(e.credits), Number(e.costUsd)])).toEqual([["tool", 5, 0.05]]);
    expect(balance).toBe(-5);
  });

  it("a tool that isn't run (blocked by the daily limit) isn't charged", async () => {
    const { brandId, owner, inBrand } = await newBrand();
    for (let i = 0; i < 10; i++) await paidRunner.run("competitor_scan", { q: `q${i}` }, owner, { idempotencyKey: randomUUID() });
    // 10 x 5 = 50 credits: the 11th goes over the daily limit and asks instead of running.
    const eleventh = await paidRunner.run("competitor_scan", { q: "q10" }, owner, { idempotencyKey: randomUUID() });
    expect(eleventh.status).toBe("pending_approval");
    expect(await inBrand((tx) => creditBalance(tx, brandId))).toBe(-50);
  });
});

describe("the Meter contract", () => {
  it("records usage outside a transaction and converts at 1 credit = $0.01", async () => {
    const { brandId, owner, inBrand } = await newBrand();
    const ctx: Ctx = owner;
    expect(creditsFor(0.0123456)).toBe(1.2346);
    expect(await meter.record({ kind: "search", costUsd: 0.02 }, ctx)).toEqual({ credits: 2 });
    expect(await inBrand((tx) => creditBalance(tx, brandId))).toBe(-2);
  });
});
