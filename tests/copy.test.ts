import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, ToolOutcome } from "@/lib/contracts";
import { checkCopy, pricesIn } from "@/lib/copy/checks";
import { sweepDrafts } from "@/lib/copy/store";
import { agentCtx, personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { copyView } from "@/lib/surfaces/copy";
import { createMcpServer } from "@/lib/surfaces/mcp";
import { runner } from "@/lib/system";

/** M4 copywriter: the banned-words rule, copy checks, private drafts, clean-up, and the token budget. */

let brandId: string;
let ownerId: string;
let leoId: string;
let owner: Ctx;
let leo: Ctx;
let leoClaude: Ctx;
let ownerClaude: Ctx;
const tag = randomUUID().slice(0, 8);

const run = (tool: string, input: unknown, ctx: Ctx) => runner.run(tool, input, ctx, { idempotencyKey: randomUUID() });
const done = <T = Record<string, unknown>>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};
const user = async (email: string, name: string) => (await db.insert(schema.users).values({ email, name }).returning())[0].id;
type Check = { passed: boolean; problems: string[]; flags: string[] };

beforeAll(async () => {
  ownerId = await user(`c-owner-${tag}@test.dev`, "Maya");
  brandId = (await createBrand(ownerId, { name: "Copy Co" })).id;
  leoId = await user(`c-leo-${tag}@test.dev`, "Leo");
  await withBrand({ brandId, userId: ownerId }, async (tx) => {
    await tx.insert(schema.members).values({ brandId, userId: leoId, role: "member" });
    await tx.insert(schema.beliefs).values([
      { brandId, kind: "rule", text: "Never price under $30", check: { type: "price_floor", minCents: 3000 } },
      { brandId, kind: "voice", text: "Warm, plain, never salesy" },
    ]);
    const [p] = await tx.insert(schema.products).values({ brandId, title: "Soy candle", handle: `soy-${tag}`, createdBy: ownerId }).returning();
    await tx.insert(schema.productVariants).values([
      { brandId, productId: p.id, position: 1, title: "8 oz", price: "36.00" },
      { brandId, productId: p.id, position: 2, title: "12 oz", price: "42.00" },
    ]);
  });
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  leo = personCtx({ brandId, userId: leoId, role: "member", surface: "web" });
  const mcp = (userId: string, role: "owner" | "member") => agentCtx(personCtx({ brandId, userId, role, surface: "mcp", scopes: ["brand:read", "brand:write"] }), `mcp:client-${tag}`);
  leoClaude = mcp(leoId, "member");
  ownerClaude = mcp(ownerId, "owner");
});

afterAll(async () => {
  await sql.end();
});

describe("copy checks (no database)", () => {
  const rules = { minCents: 3000, bannedWords: ["cheap", "clean beauty"], bannedSuppliers: ["CheapWax Co"], productPrices: [3600, 4200] };

  it("reads prices in the forms copy uses", () => {
    expect(pricesIn("Now $36, or $1,200.50 for the lot; USD 30 and $4.5")).toEqual([3600, 120050, 3000, 450]);
  });

  it("problems break a rule; flags are worth a look", () => {
    expect(checkCopy("post", { body: "Our 8 oz candle, $36. Poured by hand." }, rules)).toEqual({ passed: true, problems: [], flags: [] });
    const bad = checkCopy("ad", { title: "Cheap candles, clean  beauty vibes, from $25!", body: "Was $40, 20% off this week." }, rules);
    expect(bad.passed).toBe(false);
    expect(bad.problems).toEqual(['Uses "cheap", "clean beauty", which the brand never says', "Says $25, under the brand's $30 price floor"]);
    expect(bad.flags).toEqual(["$40 doesn't match any product's price", 'Makes an offer ("20% off"): make sure it\'s real and running', "The headline is 45 characters; keep it under 40"]);
    // Whole words only.
    expect(checkCopy("post", { body: "Cheaply made? Never." }, rules).passed).toBe(true);
  });
});

describe("the banned-words rule", () => {
  it("the owner adds it on Beliefs; it then blocks those words in the brief, even for the owner", async () => {
    done(await run("add_belief", { kind: "rule", text: "We never call ourselves cheap", enforce: { type: "banned_words", words: ["cheap", "Clean beauty"] } }, owner));
    const out = await run("update_brief", { fields: { oneLiner: "Candles that aren't cheap" } }, owner);
    expect(out).toMatchObject({ status: "blocked", reasons: [expect.stringContaining('"cheap"'), expect.anything()] });
    const beliefs = done<{ beliefs: { enforced: string | null }[] }>(await run("list_beliefs", {}, leoClaude)).beliefs;
    expect(beliefs.map((b) => b.enforced)).toContain("Blocks these words in products and the brief, and flags them in copy: cheap, Clean beauty");
  });
});

describe("copy tools", () => {
  let draftId: string;

  it("check_voice without copy gives Claude the voice, rules, products and limits", async () => {
    const out = done<{ method: string; voice: string[]; rules: string[]; products: string[]; limits: string }>(await run("check_voice", { channel: "ad" }, leoClaude));
    expect(out.method).toMatch(/judge the tone yourself/);
    expect(out.voice).toEqual(["Warm, plain, never salesy"]);
    expect(out.rules).toHaveLength(2);
    expect(out.products).toEqual(["Soy candle, 8 oz: $36", "Soy candle, 12 oz: $42"]);
    expect(out.limits).toBe("headline under 40 characters; text under 125");
  });

  it("check_voice with copy checks it", async () => {
    expect(done<Check>(await run("check_voice", { channel: "post", body: "Cheap thrills at $12" }, leoClaude))).toMatchObject({ passed: false, problems: [expect.stringContaining("cheap"), expect.stringContaining("$12")] });
  });

  it("save_draft keeps it privately and returns its checks; draftId revises it", async () => {
    const saved = done<Check & { draftId: string }>(await run("save_draft", { channel: "email", title: "Slow evenings are back", body: "Our 12 oz candle is $42.", purpose: "Launch email" }, leoClaude));
    expect(saved).toMatchObject({ passed: true, problems: [], flags: [] });
    draftId = saved.draftId;
    // The action log keeps no copy of the text.
    const [row] = await withBrand({ brandId, userId: leoId }, (tx) => tx.select().from(schema.actions).where(eq(schema.actions.tool, "save_draft")).limit(1));
    expect(JSON.stringify(row.input)).not.toContain("Slow evenings");
    const revised = done<Check & { draftId: string }>(await run("save_draft", { draftId, channel: "email", title: "Slow evenings are back", body: "Our 12 oz candle is $39." }, leoClaude));
    expect(revised).toMatchObject({ draftId, passed: true, flags: ["$39 doesn't match any product's price"] });
    expect(done<{ draft: { body: string; purpose: string | null } }>(await run("list_drafts", { draftId }, leoClaude)).draft).toMatchObject({ body: "Our 12 oz candle is $39.", purpose: null });
  });

  it("is private until shared: not even the owner (or their Claude) sees it", async () => {
    expect((await copyView(owner)).shared).toEqual([]);
    expect(done<{ total: number }>(await run("list_drafts", {}, ownerClaude)).total).toBe(0);
    expect((await run("list_drafts", { draftId }, ownerClaude)).status).toBe("failed");
    expect((await run("save_draft", { draftId, channel: "email", body: "Taken over" }, ownerClaude)).status).toBe("failed");
  });

  it("only the author shares, on the web; then the team reads it, checked against today's rules", async () => {
    expect((await run("share_draft", { draftId, shared: true }, leoClaude)).status).toBe("denied");
    expect((await run("share_draft", { draftId, shared: true }, owner)).status).toBe("failed");
    expect(done(await run("share_draft", { draftId, shared: true }, leo))).toEqual({ shared: true, changed: true });

    const seen = (await copyView(owner)).shared;
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ by: "Leo", title: "Slow evenings are back", check: { passed: true } });

    // A rule added later catches older copy.
    done(await run("add_belief", { kind: "rule", text: "Never mention evenings", enforce: { type: "banned_words", words: ["evenings"] } }, owner));
    expect((await copyView(owner)).shared[0].check).toMatchObject({ passed: false, problems: [expect.stringContaining('"evenings"')] });
    expect((await run("delete_draft", { draftId }, owner)).status).toBe("failed");
    expect(done(await run("delete_draft", { draftId }, leo))).toEqual({ deleted: true });
  });
});

describe("keeping drafts small", () => {
  it("deletes unshared drafts untouched for 60 days; keeps shared and recent ones", async () => {
    const save = async (body: string) => done<{ draftId: string }>(await run("save_draft", { channel: "post", body: `${body} ${tag}` }, leoClaude)).draftId;
    const old = await save("old");
    const oldShared = await save("old shared");
    const recent = await save("recent");
    done(await run("share_draft", { draftId: oldShared, shared: true }, leo));
    const age = (id: string, days: number) =>
      withBrand({ brandId, userId: leoId }, (tx) => tx.update(schema.drafts).set({ updatedAt: new Date(Date.now() - days * 86_400_000) }).where(eq(schema.drafts.id, id)));
    await age(old, 61);
    await age(oldShared, 61);
    await age(recent, 59);

    expect((await sweepDrafts(new Date())).find((s) => s.brandId === brandId)?.removed).toBe(1);
    const left = await withBrand({ brandId, userId: leoId }, (tx) => tx.select({ id: schema.drafts.id }).from(schema.drafts).where(eq(schema.drafts.brandId, brandId)));
    expect(left.map((r) => r.id).sort()).toEqual([oldShared, recent].sort());
  });
});

describe("token budget", () => {
  const TOOLS = ["check_voice", "save_draft", "list_drafts"];

  it("Claude sees only the three copy tools, and they stay small", async () => {
    const server = createMcpServer({ userId: leoId, clientId: "av_test", clientName: "Test", scopes: ["brand:read", "brand:write"] });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const all = (await client.listTools()).tools.map((t) => t.name);
    expect(all).not.toContain("share_draft");
    expect(all).not.toContain("delete_draft");
    const tools = (await client.listTools()).tools.filter((t) => TOOLS.includes(t.name));
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    const sizes = Object.fromEntries(tools.map((t) => [t.name, JSON.stringify(t).length]));
    expect(Object.values(sizes).reduce((x, y) => x + y, 0), JSON.stringify(sizes)).toBeLessThanOrEqual(4_000);
    for (const t of tools) expect((t.description ?? "").length, t.name).toBeLessThanOrEqual(200);
    await client.close();
  });

  it("check_voice's start reply stays small", async () => {
    expect(JSON.stringify(done(await run("check_voice", { channel: "post" }, leoClaude))).length).toBeLessThanOrEqual(3_000);
  });
});
