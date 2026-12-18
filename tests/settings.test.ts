import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, ToolOutcome } from "@/lib/contracts";
import { agentCtx, personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { createPolicyEngine } from "@/lib/policy/engine";
import { approvalSettings } from "@/lib/policy/settings";
import { approvalsView } from "@/lib/surfaces/web";
import { approvals, registry, runner } from "@/lib/system";

/**
 * M3's approval settings: the owner sets, per kind of action, whether it runs on its own, asks first or never runs,
 * with its limit. Floors can't be lowered, and no agent or AI app can ever change them.
 */

let brandId: string;
let ownerId: string;
let owner: Ctx;
let member: Ctx;

const run = (input: unknown, ctx: Ctx) => runner.run("set_approval_setting", input, ctx, { idempotencyKey: randomUUID() });
const done = <T>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};
const setting = async (cls: string) => (await withBrand({ brandId, userId: ownerId }, (tx) => approvalSettings(tx, brandId))).find((s) => s.actionClass === cls)!;
const instant = (estCredits: number) => ({ tool: "web_search", actionClass: "instant_tool" as const, input: {}, estCredits, idempotencyKey: "" });

beforeAll(async () => {
  const [u] = await db.insert(schema.users).values({ email: `s-owner-${randomUUID()}@test.dev` }).returning();
  ownerId = u.id;
  brandId = (await createBrand(ownerId, { name: "Settings Co" })).id;
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  const [m] = await db.insert(schema.users).values({ email: `s-member-${randomUUID()}@test.dev` }).returning();
  await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: m.id, role: "member" }));
  member = personCtx({ brandId, userId: m.id, role: "member", surface: "web" });
});

afterAll(async () => {
  await sql.end();
});

describe("approval settings", () => {
  it("start at the defaults, with the floors shown as fixed", async () => {
    const all = await withBrand({ brandId, userId: ownerId }, (tx) => approvalSettings(tx, brandId));
    expect(all.map((s) => [s.actionClass, s.mode, s.limit, s.version])).toEqual([
      ["read", "auto", null, 0],
      ["draft", "auto", null, 0],
      ["instant_tool", "auto", 50, 0],
      ["delegate", "auto", null, 0],
      ["write_knowledge", "ask", null, 0],
      ["paid_job", "ask", null, 0],
      ["post_gig", "ask", null, 0],
      ["connector_write", "ask", null, 0],
      ["personal", "auto", null, 0],
    ]);
    expect(all.filter((s) => !s.rule.modes.length).map((s) => s.actionClass)).toEqual(["read", "write_knowledge", "personal"]);
  });

  it("the owner's change applies to the next request, and is versioned", async () => {
    const engine = createPolicyEngine();
    expect((await engine.evaluate(instant(40), agentCtx(owner, "a"))).verdict).toBe("auto");
    expect(done<{ changed: boolean; version: number }>(await run({ actionClass: "instant_tool", mode: "auto", limit: 20, baseVersion: 0 }, owner))).toMatchObject({ changed: true, version: 1 });
    const d = await engine.evaluate(instant(40), agentCtx(owner, "a"));
    expect(d).toMatchObject({ verdict: "ask", reasons: expect.arrayContaining([expect.stringMatching(/daily limit of 20 credits/)]) });
    expect(await setting("instant_tool")).toMatchObject({ mode: "auto", limit: 20, version: 1, isDefault: false });
    // The same again makes no new version; an old baseVersion is refused.
    expect(done<{ changed: boolean }>(await run({ actionClass: "instant_tool", mode: "auto", limit: 20, baseVersion: 1 }, owner)).changed).toBe(false);
    expect(await run({ actionClass: "instant_tool", mode: "ask", baseVersion: 0 }, owner)).toMatchObject({ status: "failed", error: expect.stringMatching(/changed since you read it/) });
  });

  it("switching a kind off blocks it", async () => {
    done(await run({ actionClass: "connector_write", mode: "block", baseVersion: 0 }, owner));
    const d = await createPolicyEngine().evaluate({ tool: "shopify_update", actionClass: "connector_write", input: {}, estCredits: 0, idempotencyKey: "" }, owner);
    expect(d).toMatchObject({ verdict: "block", rule: "policy:connector_write" });
  });

  it("can't lower a floor: brain changes and paid jobs never run on their own", async () => {
    expect(await run({ actionClass: "write_knowledge", mode: "auto", baseVersion: 0 }, owner)).toMatchObject({ status: "failed", error: expect.stringMatching(/can't be changed/) });
    expect(await run({ actionClass: "paid_job", mode: "auto", baseVersion: 0 }, owner)).toMatchObject({ status: "failed", error: expect.stringMatching(/can't be set to "Runs on its own"/) });
    expect(await run({ actionClass: "post_gig", mode: "ask", limit: -1, baseVersion: 0 }, owner)).toMatchObject({ status: "denied", reason: "invalid_input" });
  });

  it("no agent or AI app is offered it or can run it, the owner's own agent included", async () => {
    expect(await run({ actionClass: "draft", mode: "ask", baseVersion: 0 }, agentCtx(owner, "a"))).toMatchObject({ status: "denied", reason: "people_only" });
    const mcp = personCtx({ brandId, userId: ownerId, role: "owner", surface: "mcp", scopes: ["brand:read", "brand:write"] });
    expect(await run({ actionClass: "draft", mode: "ask", baseVersion: 0 }, mcp)).toMatchObject({ status: "denied" });
    expect(registry.list({ surface: "web", forAgent: true }).map((t) => t.name)).not.toContain("set_approval_setting");
    expect(registry.list({ surface: "mcp", scopes: ["brand:read", "brand:write"] }).map((t) => t.name)).not.toContain("set_approval_setting");
  });

  it("a member's request shows the owner what it loosens, and can't run even if approved", async () => {
    const out = await run({ actionClass: "post_gig", mode: "ask", limit: 100, baseVersion: 0 }, member);
    if (out.status !== "pending_approval") throw new Error(JSON.stringify(out));
    const card = (await approvalsView(owner)).items.find((i) => i.approvalId === out.approvalId)?.setting;
    expect(card).toEqual({
      kind: "setting",
      name: "Posting gigs",
      changes: [{ label: "Approve on its own up to", from: "none", to: "100 credits" }],
      lessProtection: "Gigs costing up to 100 credits will be approved without asking you.",
    });
    const result = await approvals.decide(out.approvalId, "approved", owner);
    expect(result).toMatchObject({ decision: "approved", outcome: { status: "failed", error: expect.stringMatching(/Only the owner/) } });
    expect((await setting("post_gig")).version).toBe(0);
  });
});
