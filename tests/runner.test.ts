import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { db, schema, sql } from "@/db";
import type { Ctx, DomainEvent, PolicyDecision, PolicyEngine } from "@/lib/contracts";
import { personCtx } from "@/lib/core/ctx";
import { listeningReady, subscribe } from "@/lib/core/events";
import { createToolRunner } from "@/lib/core/runner";
import { withBrand } from "@/lib/core/tenant";
import { appTool, createRegistry } from "@/lib/core/tools";
import { createBrand } from "@/lib/identity/brands";

// ---------- test tools ----------

const getBrief = appTool({
  name: "get_brief",
  description: "Read the latest brief.",
  input: z.object({}),
  output: z.object({ version: z.number(), fields: z.record(z.string(), z.unknown()) }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "brand",
  handler: async (_i, { db: tx }) => {
    const [b] = await tx.select().from(schema.briefVersions).orderBy(desc(schema.briefVersions.version)).limit(1);
    return { version: b.version, fields: b.fields };
  },
});

const updateBrief = appTool({
  name: "update_brief",
  description: "Write a new brief version.",
  input: z.object({ field: z.string(), value: z.string() }),
  output: z.object({ version: z.number() }),
  actionClass: "write_knowledge",
  scope: "brand:write",
  estCredits: 1,
  visibility: "brand",
  handler: async ({ field, value }, { ctx, db: tx }) => {
    const [b] = await tx.select().from(schema.briefVersions).orderBy(desc(schema.briefVersions.version)).limit(1);
    const version = b.version + 1;
    await tx.insert(schema.briefVersions).values({
      brandId: ctx.brandId,
      version,
      fields: { ...b.fields, [field]: value },
      source: "agent",
      authorId: ctx.principalId,
    });
    return { version };
  },
});

/** Writes, then throws: the write must not survive. */
const explode = appTool({
  ...updateBrief,
  name: "explode",
  handler: async (input, env) => {
    await updateBrief.handler(input, env);
    throw new Error("supplier API down");
  },
});

const badOutput = appTool({
  ...updateBrief,
  name: "bad_output",
  handler: async () => ({ version: "two" }) as unknown as { version: number },
});

const webOnly = appTool({ ...getBrief, name: "web_only", surfaces: ["web"] });

const registry = createRegistry([getBrief, updateBrief, explode, badOutput, webOnly]);

/** Policy stand-in: P0-7 builds the real engine. Records what it was asked. */
let nextDecision: PolicyDecision = { verdict: "auto", reasons: [] };
const asked: string[] = [];
const policy: PolicyEngine = {
  async evaluate(action) {
    asked.push(action.tool);
    return nextDecision;
  },
};
const runner = createToolRunner({ registry, policy });

// ---------- fixtures ----------

let owner: string;
let brandId: string;
let ctx: Ctx;
const events: DomainEvent[] = [];

beforeAll(async () => {
  const [u] = await db.insert(schema.users).values({ email: `runner-${randomUUID()}@test.dev` }).returning();
  owner = u.id;
  brandId = (await createBrand(owner, { name: "Runner Co" })).id;
  ctx = personCtx({ brandId, userId: owner, role: "owner", surface: "web" });
  subscribe(brandId, (e) => events.push(e));
  await listeningReady();
});

beforeEach(() => {
  nextDecision = { verdict: "auto", reasons: [] };
  asked.length = 0;
});

afterAll(async () => {
  await sql.end();
});

const key = () => randomUUID();
const inBrand = <T>(fn: Parameters<typeof withBrand<T>>[1]) => withBrand({ brandId, userId: owner }, fn);
/** Reads the brief straight from the database, so it works whatever the fake policy is set to. */
const briefVersion = async () => {
  const [b] = await inBrand((tx) => tx.select().from(schema.briefVersions).orderBy(desc(schema.briefVersions.version)).limit(1));
  return { output: { version: b.version } };
};
const auditFor = (actionId: string) =>
  inBrand((tx) => tx.select().from(schema.auditEvents).where(eq(schema.auditEvents.actionId, actionId)));
async function eventsNamed(name: string, n = 1) {
  for (let i = 0; i < 50 && events.filter((e) => e.name === name).length < n; i++) await new Promise((r) => setTimeout(r, 20));
  return events.filter((e) => e.name === name);
}

// ---------- tests ----------

describe("denials happen before policy", () => {
  it("unknown tool, wrong surface, missing scope, invalid input", async () => {
    expect(await runner.run("nope", {}, ctx, { idempotencyKey: key() })).toMatchObject({ status: "denied", reason: "unknown_tool" });
    const mcpRead = personCtx({ brandId, userId: owner, role: "owner", surface: "mcp", scopes: ["brand:read"] });
    expect(await runner.run("web_only", {}, mcpRead, { idempotencyKey: key() })).toMatchObject({ status: "denied", reason: "surface" });
    expect(await runner.run("update_brief", { field: "a", value: "b" }, mcpRead, { idempotencyKey: key() })).toMatchObject({
      status: "denied",
      reason: "scope",
    });
    const mcpNoScopes = personCtx({ brandId, userId: owner, role: "owner", surface: "mcp" });
    expect(await runner.run("get_brief", {}, mcpNoScopes, { idempotencyKey: key() })).toMatchObject({ status: "denied", reason: "scope" });
    expect(await runner.run("update_brief", { field: 1 }, ctx, { idempotencyKey: key() })).toMatchObject({
      status: "denied",
      reason: "invalid_input",
    });
    expect(asked).toEqual([]);
  });
});

describe("read, auto", () => {
  it("runs, is audited, emits, and makes no Action", async () => {
    const before = (await inBrand((tx) => tx.select().from(schema.actions))).length;
    const out = await runner.run("get_brief", {}, ctx, { idempotencyKey: key() });
    expect(out).toMatchObject({ status: "done", output: { version: 1 }, visibility: "brand" });
    expect(asked).toEqual(["get_brief"]);
    expect((await inBrand((tx) => tx.select().from(schema.actions))).length).toBe(before);
    const audits = await inBrand((tx) => tx.select().from(schema.auditEvents).where(eq(schema.auditEvents.event, "core.tool.called")));
    expect(audits.length).toBeGreaterThan(0);
    expect(audits[0]).toMatchObject({ principalId: owner, actorKind: "person", refs: { tool: "get_brief" } });
    expect((await eventsNamed("core.tool.called")).length).toBeGreaterThan(0);
  });
});

describe("write, auto", () => {
  it("executes once, records the Action, audits and emits", async () => {
    const v = (await briefVersion()).output.version;
    const k = key();
    const out = await runner.run("update_brief", { field: "price", value: "$40" }, ctx, { idempotencyKey: k });
    expect(out).toMatchObject({ status: "done", output: { version: v + 1 } });
    const actionId = (out as { actionId: string }).actionId;
    const [action] = await inBrand((tx) => tx.select().from(schema.actions).where(eq(schema.actions.id, actionId)));
    expect(action).toMatchObject({ status: "executed", verdict: "auto", actionClass: "write_knowledge", idempotencyKey: k });
    expect((await auditFor(actionId)).map((a) => a.event)).toEqual(["core.action.executed"]);
    expect((await eventsNamed("core.action.executed")).some((e) => e.payload.actionId === actionId)).toBe(true);

    // Same key again: same answer, nothing new written.
    const again = await runner.run("update_brief", { field: "price", value: "$40" }, ctx, { idempotencyKey: k });
    expect(again).toEqual({ ...out });
    expect((await briefVersion()).output.version).toBe(v + 1);
  });

  it("two concurrent calls with one key apply once", async () => {
    const v = (await briefVersion()).output.version;
    const k = key();
    const [a, b] = await Promise.all([
      runner.run("update_brief", { field: "x", value: "1" }, ctx, { idempotencyKey: k }),
      runner.run("update_brief", { field: "x", value: "1" }, ctx, { idempotencyKey: k }),
    ]);
    expect((a as { actionId: string }).actionId).toBe((b as { actionId: string }).actionId);
    expect((await briefVersion()).output.version).toBe(v + 1);
  });
});

describe("ask", () => {
  it("creates a pending Action and an approval that reminds the owner after 72 h, changes nothing, audits and emits", async () => {
    nextDecision = { verdict: "ask", reasons: ["write_knowledge defaults to ask"] };
    const v = (await briefVersion()).output.version;
    const out = await runner.run("update_brief", { field: "name", value: "Rootwell" }, ctx, { idempotencyKey: key() });
    expect(out.status).toBe("pending_approval");
    const { actionId, approvalId } = out as { actionId: string; approvalId: string };
    const [approval] = await inBrand((tx) => tx.select().from(schema.approvals).where(eq(schema.approvals.id, approvalId)));
    expect(approval).toMatchObject({ actionId, decision: "pending", remindedAt: null });
    const hours = (approval.remindAt.getTime() - Date.now()) / 3600_000;
    expect(hours).toBeGreaterThan(71.9);
    expect(hours).toBeLessThanOrEqual(72);
    expect((await briefVersion()).output.version).toBe(v);
    expect((await auditFor(actionId)).map((a) => a.event)).toEqual(["core.action.proposed"]);
    expect((await eventsNamed("core.approval.requested")).some((e) => e.payload.approvalId === approvalId)).toBe(true);
  });
});

describe("block", () => {
  it("refuses with the rule, changes nothing, audits and emits", async () => {
    nextDecision = { verdict: "block", rule: "price_floor", reasons: ["Price under the $30 floor"] };
    const v = (await briefVersion()).output.version;
    const out = await runner.run("update_brief", { field: "price", value: "$10" }, ctx, { idempotencyKey: key() });
    expect(out).toMatchObject({ status: "blocked", rule: "price_floor", reasons: ["Price under the $30 floor"] });
    expect((await briefVersion()).output.version).toBe(v);
    const actionId = (out as { actionId: string }).actionId;
    expect((await auditFor(actionId)).map((a) => [a.event, a.refs.rule])).toEqual([["core.action.blocked", "price_floor"]]);
    expect((await eventsNamed("core.action.blocked")).length).toBeGreaterThan(0);
  });

  it("policy can block a read too", async () => {
    nextDecision = { verdict: "block", rule: "restricted", reasons: [] };
    expect(await runner.run("get_brief", {}, ctx, { idempotencyKey: key() })).toMatchObject({ status: "blocked", rule: "restricted" });
  });
});

describe("executeApproved", () => {
  async function pendingAction() {
    nextDecision = { verdict: "ask", reasons: [] };
    const out = (await runner.run("update_brief", { field: "tagline", value: "Roots first" }, ctx, { idempotencyKey: key() })) as {
      actionId: string;
    };
    nextDecision = { verdict: "auto", reasons: [] };
    return out.actionId;
  }
  // P0-8 builds the approvals service; here we approve by hand.
  const approve = (actionId: string) =>
    inBrand((tx) => tx.update(schema.actions).set({ status: "approved" }).where(eq(schema.actions.id, actionId)));

  it("refuses an action that isn't approved", async () => {
    const actionId = await pendingAction();
    await expect(runner.executeApproved(actionId, ctx)).rejects.toThrow(/pending_approval, not approved/);
  });

  it("applies an approved action once, even when called twice at the same time", async () => {
    const actionId = await pendingAction();
    const v = (await briefVersion()).output.version;
    await approve(actionId);
    const [a, b] = await Promise.all([runner.executeApproved(actionId, ctx), runner.executeApproved(actionId, ctx)]);
    expect(a).toMatchObject({ status: "done", output: { version: v + 1 } });
    expect(b).toMatchObject({ status: "done", output: { version: v + 1 } });
    expect((await briefVersion()).output.version).toBe(v + 1);
    expect((await auditFor(actionId)).map((x) => x.event).sort()).toEqual(["core.action.executed", "core.action.proposed"]);
    // A third call later still returns the stored result.
    expect(await runner.executeApproved(actionId, ctx)).toMatchObject({ status: "done", output: { version: v + 1 } });
  });
});

describe("failures", () => {
  it("rolls back a handler's writes, records the failure, audits and emits", async () => {
    const v = (await briefVersion()).output.version;
    const out = await runner.run("explode", { field: "a", value: "b" }, ctx, { idempotencyKey: key() });
    expect(out).toMatchObject({ status: "failed", error: "supplier API down" });
    expect((await briefVersion()).output.version).toBe(v);
    const actionId = (out as { actionId: string }).actionId;
    const [action] = await inBrand((tx) => tx.select().from(schema.actions).where(eq(schema.actions.id, actionId)));
    expect(action).toMatchObject({ status: "failed", error: "supplier API down" });
    expect((await auditFor(actionId)).map((a) => a.event)).toEqual(["core.action.failed"]);
  });

  it("treats output that breaks the tool's schema as a failure and keeps nothing", async () => {
    const v = (await briefVersion()).output.version;
    const out = await runner.run("bad_output", { field: "a", value: "b" }, ctx, { idempotencyKey: key() });
    expect(out.status).toBe("failed");
    expect((out as { error: string }).error).toMatch(/schema/);
    expect((await briefVersion()).output.version).toBe(v);
  });
});

describe("tenancy", () => {
  it("a non-member principal can't run tools in the brand", async () => {
    const [stranger] = await db.insert(schema.users).values({ email: `stranger-${randomUUID()}@test.dev` }).returning();
    const strangerCtx = personCtx({ brandId, userId: stranger.id, role: "owner", surface: "web" });
    await expect(runner.run("get_brief", {}, strangerCtx, { idempotencyKey: key() })).rejects.toThrow(/Not a member/);
    await expect(runner.run("update_brief", { field: "a", value: "b" }, strangerCtx, { idempotencyKey: key() })).rejects.toThrow(
      /Not a member/,
    );
  });
});

describe("registry", () => {
  it("rejects duplicate names and filters by surface and scope", () => {
    expect(() => createRegistry([getBrief, getBrief])).toThrow(/Duplicate/);
    const names = (f: Parameters<typeof registry.list>[0]) => registry.list(f).map((t) => t.name).sort();
    expect(names({ surface: "web" })).toEqual(["bad_output", "explode", "get_brief", "update_brief", "web_only"]);
    expect(names({ surface: "mcp", scopes: ["brand:read"] })).toEqual(["get_brief"]);
    expect(names({ surface: "mcp" })).toEqual([]);
  });
});
