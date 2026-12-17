import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, ToolOutcome } from "@/lib/contracts";
import { agentCtx, personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { mergeBrief } from "@/lib/knowledge/brief";
import { approvals, registry, runner } from "@/lib/system";

/** P0-9 done-when: the brief tools work from the web and over MCP; agents' update_brief goes through ask; people edit directly. */

let brandId: string;
let ownerId: string;
let web: Ctx;
let agent: Ctx;
let memberId: string;
let mcpRead: Ctx;
let mcpWrite: Ctx;

const run = (name: string, input: unknown, ctx: Ctx) => runner.run(name, input, ctx, { idempotencyKey: randomUUID() });
const done = <T>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};
type Brief = { version: number; fields: Record<string, unknown>; usable: boolean; missing: string[]; source: string };

beforeAll(async () => {
  const [u] = await db.insert(schema.users).values({ email: `brief-${randomUUID()}@test.dev` }).returning();
  ownerId = u.id;
  brandId = (await createBrand(ownerId, { name: "Rootwell" })).id;
  web = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  agent = agentCtx(web, "brand-agent");
  mcpRead = personCtx({ brandId, userId: ownerId, role: "owner", surface: "mcp", scopes: ["brand:read"] });
  mcpWrite = personCtx({ brandId, userId: ownerId, role: "owner", surface: "mcp", scopes: ["brand:read", "brand:write"] });
  const [m] = await db.insert(schema.users).values({ email: `brief-member-${randomUUID()}@test.dev` }).returning();
  memberId = m.id;
  await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: memberId, role: "member" }));
  await withBrand({ brandId, userId: ownerId }, (tx) =>
    tx.insert(schema.beliefs).values([
      { brandId, kind: "voice", text: "Warm, plain, no hype" },
      { brandId, kind: "rule", text: "Never sell under $30", check: { type: "price_floor", minCents: 3000 } },
    ]),
  );
});

afterAll(async () => {
  await sql.end();
});

describe("the tool table", () => {
  it("offers all four tools on the web, reads and proposals to a read-only MCP token, and marks reads read-only", () => {
    expect(registry.list({ surface: "web" }).map((t) => t.name)).toEqual(
      expect.arrayContaining(["get_brand_context", "get_brief", "propose_brief_edit", "update_brief"]),
    );
    expect(registry.list({ surface: "mcp", scopes: ["brand:read"] }).map((t) => t.name).filter((n) => /brief|brand_context/.test(n)).sort()).toEqual([
      "get_brand_context",
      "get_brief",
      "propose_brief_edit",
    ]);
    expect(Object.fromEntries(registry.list({ surface: "web" }).map((t) => [t.name, t.readOnly]))).toMatchObject({
      get_brand_context: true,
      get_brief: true,
      propose_brief_edit: true,
      update_brief: false,
    });
  });
});

describe("reading", () => {
  it("get_brand_context returns the brand, brief, beliefs and what's missing, from web and MCP alike", async () => {
    const fromWeb = done<{ brand: { name: string }; brief: Brief; voice: string[]; rules: string[] }>(await run("get_brand_context", {}, web));
    expect(fromWeb).toMatchObject({ brand: { name: "Rootwell", stage: "shape" }, voice: ["Warm, plain, no hype"], rules: ["Never sell under $30"] });
    expect(fromWeb.brief).toMatchObject({ version: 1, usable: false });
    expect(fromWeb.brief.missing).toContain("oneLiner");
    expect(done(await run("get_brand_context", {}, mcpRead))).toEqual(fromWeb);
  });

  it("get_brief reads the latest or an older version", async () => {
    expect(done<Brief>(await run("get_brief", {}, mcpRead)).version).toBeGreaterThanOrEqual(1);
    expect(done<Brief>(await run("get_brief", { version: 1 }, web))).toMatchObject({ version: 1, fields: {} });
    expect(await run("get_brief", { version: 999 }, web)).toMatchObject({ status: "failed", error: "There is no brief version 999" });
  });
});

describe("proposing", () => {
  it("shows the changes without saving, and runs straight away even over MCP", async () => {
    const before = done<Brief>(await run("get_brief", {}, web)).version;
    const out = done<{ baseVersion: number; changes: unknown[] }>(
      await run("propose_brief_edit", { fields: { oneLiner: "Self-watering planters for busy renters", competitors: ["Lechuza"] } }, mcpRead),
    );
    expect(out.baseVersion).toBe(before);
    expect(out.changes).toEqual([
      { field: "oneLiner", from: null, to: "Self-watering planters for busy renters" },
      { field: "competitors", from: null, to: ["Lechuza"] },
    ]);
    expect(done<Brief>(await run("get_brief", {}, web)).version).toBe(before);
  });

  it("rejects fields that aren't in the brief", async () => {
    expect(await run("propose_brief_edit", { fields: { favouriteColour: "green" } }, web)).toMatchObject({ status: "denied", reason: "invalid_input" });
  });
});

describe("updating", () => {
  it("the brand agent's edit asks for approval by default, then saves a new version with its source and action", async () => {
    const before = done<Brief>(await run("get_brief", {}, web)).version;
    const out = await run(
      "update_brief",
      { fields: { oneLiner: "Self-watering planters for busy renters", customer: "Renters in small flats", positioning: "Never water for 3 weeks" }, baseVersion: before, reason: "From our chat" },
      agent,
    );
    expect(out.status).toBe("pending_approval");
    expect(done<Brief>(await run("get_brief", {}, web)).version).toBe(before);

    const { approvalId, actionId } = out as { approvalId: string; actionId: string };
    const res = await approvals.decide(approvalId, "approved", web);
    expect(res).toMatchObject({ decision: "approved", outcome: { status: "done", output: { version: before + 1 } } });
    const brief = done<Brief>(await run("get_brief", {}, web));
    expect(brief).toMatchObject({ version: before + 1, usable: true, source: "agent" });
    const [row] = await withBrand({ brandId, userId: ownerId }, (tx) =>
      tx.select().from(schema.briefVersions).where(eq(schema.briefVersions.version, before + 1)),
    );
    expect(row.actionId).toBe(actionId);
  });

  it("the owner's agent and AI apps always ask, even when the brand sets brief edits to auto, and MCP edits record the source", async () => {
    await withBrand({ brandId, userId: ownerId }, (tx) =>
      tx.insert(schema.policies).values({ brandId, actionClass: "write_knowledge", mode: "auto", version: 1 }),
    );
    const fromAgent = await run("update_brief", { fields: { goals: "First 100 orders by March" } }, agent);
    expect(fromAgent.status).toBe("pending_approval");

    expect(await run("update_brief", { fields: { goals: "x" } }, mcpRead)).toMatchObject({ status: "denied", reason: "scope" });
    const fromMcp = await run("update_brief", { fields: { price: "$42" } }, mcpWrite);
    expect(fromMcp.status).toBe("pending_approval");
    await approvals.decide((fromMcp as { approvalId: string }).approvalId, "approved", web);
    expect(done<Brief>(await run("get_brief", {}, web))).toMatchObject({ fields: { price: "$42" }, source: "mcp" });
  });

  it("a price under the brand's floor is blocked from any surface, and for the owner too", async () => {
    expect(await run("update_brief", { fields: { price: "$19" } }, web)).toMatchObject({ status: "blocked", rule: "rule:price_floor" });
    expect(await run("update_brief", { fields: { price: "$19" } }, agent)).toMatchObject({ status: "blocked", rule: "rule:price_floor" });
    expect(await run("update_brief", { fields: { price: "$19" } }, mcpWrite)).toMatchObject({ status: "blocked", rule: "rule:price_floor" });
  });

  it("an approval made against an old version is refused when it runs, instead of overwriting newer changes", async () => {
    await withBrand({ brandId, userId: ownerId }, (tx) =>
      tx.insert(schema.policies).values({ brandId, actionClass: "write_knowledge", mode: "ask", version: 2 }),
    );
    const base = done<Brief>(await run("get_brief", {}, web)).version;
    const stale = (await run("update_brief", { fields: { channels: ["Etsy"] }, baseVersion: base }, agent)) as { approvalId: string };
    const newer = (await run("update_brief", { fields: { channels: ["Shopify store"] }, baseVersion: base }, agent)) as { approvalId: string };
    await approvals.decide(newer.approvalId, "approved", web);
    const res = await approvals.decide(stale.approvalId, "approved", web);
    expect(res).toMatchObject({ decision: "approved", outcome: { status: "failed" } });
    expect((res as { outcome: { error: string } }).outcome.error).toMatch(/changed since version/);
    expect(done<Brief>(await run("get_brief", {}, web)).fields.channels).toEqual(["Shopify store"]);
  });

  it("an edit that changes nothing saves no version", async () => {
    const brief = done<Brief>(await run("get_brief", {}, web));
    const out = await run("update_brief", { fields: { price: brief.fields.price as string } }, agent);
    const pending = out as { approvalId: string };
    const res = await approvals.decide(pending.approvalId, "approved", web);
    expect(res).toMatchObject({ outcome: { status: "done", output: { version: brief.version, changes: [] } } });
  });
});

describe("direct edits on the web", () => {
  it("an owner's own edit is saved straight away as a user edit", async () => {
    const before = done<Brief>(await run("get_brief", {}, web)).version;
    const out = await run("update_brief", { fields: { goals: "Wholesale to 10 shops" }, baseVersion: before }, web);
    expect(out).toMatchObject({ status: "done", output: { version: before + 1 } });
    expect(done<Brief>(await run("get_brief", {}, web))).toMatchObject({ version: before + 1, source: "user_edit", fields: { goals: "Wholesale to 10 shops" } });
  });

  it("a member's own edit waits for an owner, then is saved as theirs", async () => {
    const member = personCtx({ brandId, userId: memberId, role: "member", surface: "web" });
    const before = done<Brief>(await run("get_brief", {}, member)).version;
    const out = await run("update_brief", { fields: { goals: "Wholesale to 12 shops" }, baseVersion: before }, member);
    expect(out.status).toBe("pending_approval");
    expect(done<Brief>(await run("get_brief", {}, web)).version).toBe(before);
    await approvals.decide((out as { approvalId: string }).approvalId, "approved", web);
    const brief = done<Brief>(await run("get_brief", {}, web));
    expect(brief).toMatchObject({ version: before + 1, source: "user_edit", fields: { goals: "Wholesale to 12 shops" } });
    const [row] = await withBrand({ brandId, userId: ownerId }, (tx) =>
      tx.select().from(schema.briefVersions).where(eq(schema.briefVersions.version, before + 1)),
    );
    expect(row.authorId).toBe(memberId);
  });

  it("an owner's edit made against an old version is refused, not merged over newer changes", async () => {
    const base = done<Brief>(await run("get_brief", {}, web)).version;
    await run("update_brief", { fields: { goals: "Newer goal" }, baseVersion: base }, web);
    const late = await run("update_brief", { fields: { goals: "Older goal" }, baseVersion: base }, web);
    expect(late).toMatchObject({ status: "failed" });
    expect((late as { error: string }).error).toMatch(/changed since version/);
    expect(done<Brief>(await run("get_brief", {}, web)).fields.goals).toBe("Newer goal");
  });
});

describe("merging", () => {
  it("clears a field on an empty value and skips unchanged ones", () => {
    const { fields, changes } = mergeBrief({ price: "$40", channels: ["Etsy"] }, { price: "$40", channels: [], goals: "Launch" });
    expect(fields).toEqual({ price: "$40", goals: "Launch" });
    expect(changes).toEqual([
      { field: "channels", from: ["Etsy"], to: null },
      { field: "goals", from: null, to: "Launch" },
    ]);
  });
});
