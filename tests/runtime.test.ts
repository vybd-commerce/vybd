import { randomUUID } from "node:crypto";
import type { BetaToolResultBlockParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { createApprovalService, remindOwners } from "@/lib/policy/approvals";
import { inlineDispatcher } from "@/lib/runtime/dispatch";
import { createEngine, MAX_TURNS } from "@/lib/runtime/engine";
import { scriptedModel, type ModelRequest } from "@/lib/runtime/model";
import { createRuntime } from "@/lib/runtime/runs";
import { asTranscript } from "@/lib/runtime/transcript";
import { registry, runner } from "@/lib/system";

/** P0-11: the agent loop, in-process with a scripted model, through the real runner, policy and approvals. */

let ownerId: string;
let brandId: string;
let agentId: string;
let owner: Ctx;

beforeAll(async () => {
  const [u] = await db.insert(schema.users).values({ email: `rt-${randomUUID()}@test.dev` }).returning();
  ownerId = u.id;
  brandId = (await createBrand(ownerId, { name: "Rootwell" })).id;
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  await withBrand({ brandId, userId: ownerId }, async (tx) => {
    [{ id: agentId }] = await tx.select().from(schema.agents).where(eq(schema.agents.kind, "brand"));
    await tx.insert(schema.beliefs).values({ brandId, kind: "rule", text: "Never sell under $30", check: { type: "price_floor", minCents: 3000 } });
  });
});

afterAll(async () => {
  await sql.end();
});

function setup(script: Parameters<typeof scriptedModel>[0]) {
  const model = scriptedModel(script);
  const engine = createEngine({ model, runner, registry });
  const dispatcher = inlineDispatcher(engine);
  const runtime = createRuntime({ dispatcher });
  const approvals = createApprovalService({ runner, onDecided: (e) => runtime.approvalDecided(e) });
  return { model, engine, dispatcher, runtime, approvals };
}

const inBrand = <T>(fn: Parameters<typeof withBrand<T>>[1]) => withBrand({ brandId, userId: ownerId }, fn);
const runRow = (runId: string) => inBrand(async (tx) => (await tx.select().from(schema.runs).where(eq(schema.runs.id, runId)))[0]);
const messagesOf = (conversationId: string) =>
  inBrand((tx) =>
    tx
      .select({ role: schema.messages.role, content: schema.messages.content })
      .from(schema.messages)
      .where(eq(schema.messages.conversationId, conversationId))
      .orderBy(asc(schema.messages.createdAt)),
  );
const results = (req: ModelRequest) => req.messages.at(-1)!.content as BetaToolResultBlockParam[];
const brief = () => inBrand(async (tx) => (await tx.select().from(schema.briefVersions).where(eq(schema.briefVersions.brandId, brandId))).at(-1)!);

describe("chat", () => {
  it("reads the brand, answers, and records the reply, steps and audit trail", async () => {
    const { model, runtime, dispatcher } = setup([
      { tools: [{ name: "get_brand_context", input: {} }] },
      { text: "Rootwell's brief is empty so far. What do you sell?" },
    ]);
    const { runId, conversationId } = await runtime.startRun({ agentId, message: "What do you know about us?" }, owner);
    expect(dispatcher.ended).toEqual(["done"]);

    expect(await messagesOf(conversationId!)).toEqual([
      { role: "user", content: "What do you know about us?" },
      { role: "assistant", content: "Rootwell's brief is empty so far. What do you sell?" },
    ]);
    const run = await runRow(runId);
    expect(run).toMatchObject({ status: "done", promptVersion: "v0.2" });

    // The model saw the brand context, tagged with its source, and the tool's result.
    expect(model.requests[0].system).toMatch(/<source kind="brand" id="[^"]+">Name: Rootwell/);
    expect(model.requests[0].system).toMatch(/<source kind="belief" type="rule">Never sell under \$30<\/source>/);
    expect(model.requests[0].tools.map((t) => t.name)).toEqual([
      "add_belief",
      "add_knowledge",
      "add_lane",
      "add_task",
      "approve_job",
      "assign_task",
      "cancel_job",
      "check_research",
      "check_voice",
      "choose_applicant",
      "claim_lane",
      "compare_suppliers",
      "create_product",
      "create_supplier",
      "delete_knowledge_item",
      "delete_product",
      "delete_supplier",
      "draft_rfq",
      "fetch_url",
      "find_partners",
      "find_products",
      "find_suppliers",
      "forget",
      "get_belief",
      "get_brand_context",
      "get_brief",
      "get_job",
      "get_knowledge_item",
      "get_product",
      "get_supplier",
      "get_task",
      "get_work",
      "interview_guide",
      "list_beliefs",
      "list_drafts",
      "list_insights",
      "list_jobs",
      "list_knowledge",
      "list_lanes",
      "list_price_plans",
      "list_research",
      "list_tasks",
      "list_team",
      "list_work_templates",
      "log_interview",
      "post_work",
      "price_check",
      "promote_memory",
      "propose_brief_edit",
      "propose_to_brain",
      "quote_job",
      "recall",
      "release_lane",
      "remember",
      "remove_lane",
      "rename_lane",
      "respond_request",
      "review_job",
      "save_draft",
      "save_ideas",
      "save_persona",
      "save_positioning",
      "save_price_plan",
      "save_research",
      "save_snapshot",
      "search_knowledge",
      "shortlist_idea",
      "start_brainstorm",
      "start_market_snapshot",
      "start_personas",
      "start_positioning",
      "start_research",
      "start_supplier_search",
      "update_belief",
      "update_brief",
      "update_knowledge_item",
      "update_memory",
      "update_product",
      "update_supplier",
      "update_task",
      "verify_outcome",
    ]);
    expect(JSON.parse(results(model.requests[1])[0].content as string)).toMatchObject({ brand: { name: "Rootwell" } });

    const steps = await inBrand((tx) => tx.select().from(schema.runSteps).where(eq(schema.runSteps.runId, runId)).orderBy(asc(schema.runSteps.seq)));
    expect(steps.map((s) => [s.kind, s.name])).toEqual([
      ["model_call", "fake"],
      ["tool_call", "get_brand_context"],
      ["model_call", "fake"],
    ]);
    const events = await inBrand((tx) => tx.select({ event: schema.auditEvents.event }).from(schema.auditEvents).where(eq(schema.auditEvents.runId, runId)));
    expect(events.map((e) => e.event)).toEqual(expect.arrayContaining(["runtime.run.started", "core.tool.called", "runtime.run.done"]));
  });

  it("a later run in the same conversation sees the earlier messages", async () => {
    const first = setup([{ text: "Hi! What are you making?" }]);
    const { conversationId } = await first.runtime.startRun({ agentId, message: "Hello" }, owner);
    const second = setup([{ text: "Planters, got it." }]);
    await second.runtime.startRun({ agentId, message: "Self-watering planters", conversationId }, owner);
    expect(second.model.requests[0].messages).toEqual([
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi! What are you making?" },
      { role: "user", content: "Self-watering planters" },
    ]);
  });
});

describe("pausing for approval", () => {
  it("stops on ask, tells the person, and continues with the result once approved", async () => {
    const { model, runtime, approvals, dispatcher } = setup([
      { text: "I'll save that.", tools: [{ name: "update_brief", input: { fields: { oneLiner: "Self-watering planters" } } }] },
      { text: "Saved: the one-liner is in the brief." },
    ]);
    const before = (await brief()).version;
    const { runId, conversationId } = await runtime.startRun({ agentId, message: "Our one-liner is: self-watering planters" }, owner);
    expect(dispatcher.ended).toEqual(["waiting"]);
    const view = await runtime.getRun(runId, owner);
    expect(view).toMatchObject({ status: "waiting", waitingFor: { kind: "approval" } });
    expect((await messagesOf(conversationId!)).slice(-2)).toEqual([
      { role: "assistant", content: "I'll save that." },
      { role: "system", content: "Waiting for approval: update_brief. I'll continue once it's decided." },
    ]);
    expect((await brief()).version).toBe(before);

    await approvals.decide(view!.waitingFor!.kind === "approval" ? view!.waitingFor!.approvalId : "", "approved", owner);
    expect(dispatcher.ended).toEqual(["waiting", "done"]);
    expect(await brief()).toMatchObject({ version: before + 1, fields: { oneLiner: "Self-watering planters" }, source: "agent" });
    expect(JSON.parse(results(model.requests[1])[0].content as string)).toMatchObject({ version: before + 1 });
    expect((await messagesOf(conversationId!)).at(-1)).toEqual({ role: "assistant", content: "Saved: the one-liner is in the brief." });

    // Append-only: the resumed call is the first call plus new messages, so the cache and thinking stay valid.
    const [a, b] = model.requests;
    expect(b.system).toBe(a.system);
    expect(b.tools).toEqual(a.tools);
    expect(b.messages.slice(0, a.messages.length)).toEqual(a.messages);
  });

  it("a rejected change reaches the model as an error, and the run still finishes", async () => {
    const { model, runtime, approvals, dispatcher } = setup([
      { tools: [{ name: "update_brief", input: { fields: { goals: "World domination" } } }] },
      { text: "Understood, I've left the goals as they were." },
    ]);
    const { runId } = await runtime.startRun({ agentId, message: "Set our goal" }, owner);
    const view = await runtime.getRun(runId, owner);
    await approvals.decide((view!.waitingFor as { approvalId: string }).approvalId, "rejected", owner);
    expect(dispatcher.ended).toEqual(["waiting", "done"]);
    expect(results(model.requests[1])[0]).toMatchObject({ is_error: true, content: "The owner rejected this change. Nothing was changed." });
  });

  it("with an instant read and a held write in one turn, both results come back together, in order", async () => {
    const { model, runtime, approvals } = setup([
      { tools: [{ name: "update_brief", input: { fields: { price: "$40" } } }, { name: "get_brief", input: {} }] },
      { text: "Done." },
    ]);
    const { runId } = await runtime.startRun({ agentId, message: "Price is $40" }, owner);
    const view = await runtime.getRun(runId, owner);
    await approvals.decide((view!.waitingFor as { approvalId: string }).approvalId, "approved", owner);
    const sent = results(model.requests[1]);
    expect(sent.map((r) => r.tool_use_id)).toEqual(["toolu_fake_1_0", "toolu_fake_1_1"]);
    expect(sent[0].is_error).toBeUndefined();
  });

  it("a run waiting for approval stays paused past 72 hours: the reminder sweep doesn't end or resume it", async () => {
    const { runtime, dispatcher } = setup([
      { tools: [{ name: "update_brief", input: { fields: { channels: ["Etsy"] } } }] },
      { text: "Done." },
    ]);
    const { runId } = await runtime.startRun({ agentId, message: "We sell on Etsy" }, owner);
    await remindOwners(new Date(Date.now() + 73 * 3600 * 1000), async () => {});
    expect((await runtime.readyToResume()).filter((r) => r.runId === runId)).toEqual([]);
    expect(dispatcher.ended).toEqual(["waiting"]);
    expect((await runtime.getRun(runId, owner))?.waitingFor).toMatchObject({ approvalId: expect.any(String) });
  });
});

describe("rules and limits", () => {
  it("a write the brand's rules block comes back to the model as an error; nothing waits", async () => {
    const { model, runtime, dispatcher } = setup([
      { tools: [{ name: "update_brief", input: { fields: { price: "$12" } } }] },
      { text: "That price is under your $30 floor, so I can't set it." },
    ]);
    await runtime.startRun({ agentId, message: "Make it $12" }, owner);
    expect(dispatcher.ended).toEqual(["done"]);
    expect(results(model.requests[1])[0]).toMatchObject({ is_error: true, content: expect.stringMatching(/rule:price_floor/) });
  });

  it(`stops a run that keeps calling tools after ${MAX_TURNS} turns`, async () => {
    const { model, runtime, dispatcher } = setup(() => ({ tools: [{ name: "get_brief", input: {} }] }));
    const { runId, conversationId } = await runtime.startRun({ agentId, message: "Loop forever" }, owner);
    expect(dispatcher.ended).toEqual(["failed"]);
    expect(model.requests).toHaveLength(MAX_TURNS);
    expect(await runRow(runId)).toMatchObject({ status: "failed", error: expect.stringMatching(/Stopped after/) });
    expect((await messagesOf(conversationId!)).at(-1)!.role).toBe("system");
  });

  it("a model error fails the run with a message instead of leaving it stuck", async () => {
    const { runtime, dispatcher } = setup(() => {
      throw new Error("overloaded");
    });
    const { runId } = await runtime.startRun({ agentId, message: "Hi" }, owner);
    expect(dispatcher.ended).toEqual(["failed"]);
    expect(await runRow(runId)).toMatchObject({ status: "failed", error: "overloaded" });
  });
});

describe("repeated steps (DBOS runs a step again after a crash)", () => {
  it("a model or tool step that runs twice makes one call and one action", async () => {
    const { model, engine, runtime } = setup([
      { tools: [{ name: "update_brief", input: { fields: { problem: "Plants die" } } }] },
      { text: "ok" },
    ]);
    // Start without running: a dispatcher that does nothing, then drive the steps by hand.
    const idle = createRuntime({ dispatcher: { start: async () => {}, resume: async () => {} } });
    const { runId } = await idle.startRun({ agentId, message: "The problem is plants die" }, owner);
    const ids = { runId, brandId, principalId: ownerId };
    expect(await engine.steps.begin(ids)).toBe(0);
    expect(await engine.steps.begin(ids)).toBe(0);
    expect(await engine.steps.modelTurn(ids, 0)).toBe("tools");
    expect(await engine.steps.modelTurn(ids, 0)).toBe("tools");
    expect(model.requests).toHaveLength(1);
    expect(await engine.steps.toolTurn(ids, 0)).toBe("waiting");
    expect(await engine.steps.toolTurn(ids, 0)).toBe("waiting");
    const actions = await inBrand((tx) => tx.select().from(schema.actions).where(eq(schema.actions.runId, runId)));
    expect(actions).toHaveLength(1);
    const t = asTranscript((await runRow(runId)).transcript)!;
    expect(t).toMatchObject({ turns: 1, toolTurns: 1 });
    void runtime;
  });

  it("only one resume claims a run, however many start", async () => {
    const { engine, runtime } = setup([{ tools: [{ name: "update_brief", input: { fields: { customer: "Renters" } } }] }]);
    const idle = createRuntime({ dispatcher: { start: async () => {}, resume: async () => {} } });
    const { runId } = await idle.startRun({ agentId, message: "Customers are renters" }, owner);
    const ids = { runId, brandId, principalId: ownerId };
    await engine.steps.begin(ids);
    await engine.steps.modelTurn(ids, 0);
    await engine.steps.toolTurn(ids, 0);
    expect(await engine.steps.claimResume(ids)).toBe(false); // still pending
    const [approval] = await inBrand((tx) =>
      tx.select({ id: schema.approvals.id }).from(schema.approvals).innerJoin(schema.actions, eq(schema.actions.id, schema.approvals.actionId)).where(and(eq(schema.actions.runId, runId))),
    );
    const quiet = createApprovalService({ runner });
    await quiet.decide(approval.id, "approved", owner);
    const claims = await Promise.all([engine.steps.claimResume(ids), engine.steps.claimResume(ids), engine.steps.claimResume(ids)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    void runtime;
  });
});
