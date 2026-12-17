import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql as pg } from "@/db";
import type { Ctx, MemberRole, ToolOutcome } from "@/lib/contracts";
import { agentCtx, personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { chunkText, KNOWLEDGE_STALE_AFTER_DAYS, staleWhy, toTsQuery } from "@/lib/knowledge/store";
import { approvalsView, brainView } from "@/lib/surfaces";
import { approvals, registry, runner } from "@/lib/system";

/**
 * M2 done-when (first slice): knowledge items are stored with versions, searched with citations, filtered by who
 * may see them, and changed only through the knowledge tools: the owner directly on the web, everyone else
 * (the owner's own agent and AI apps included) as one request the owner approves.
 */

let brandId: string;
let ownerId: string;
let memberId: string;
let adminId: string;
let owner: Ctx;
let member: Ctx;
let admin: Ctx;

const run = (name: string, input: unknown, ctx: Ctx) => runner.run(name, input, ctx, { idempotencyKey: randomUUID() });
const done = <T>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};
const pending = (o: ToolOutcome) => {
  if (o.status !== "pending_approval") throw new Error(`expected pending_approval, got ${JSON.stringify(o)}`);
  return o;
};
type Hit = { itemId: string; title: string; version: number; origin: string | null; passage: string };
const search = async (query: string, ctx: Ctx) => done<{ hits: Hit[] }>(await run("search_knowledge", { query }, ctx)).hits;
const add = async (ctx: Ctx, items: Record<string, unknown>[]) => run("add_knowledge", { items }, ctx);
const addOne = async (item: Record<string, unknown>) =>
  done<{ added: { itemId: string; version: number }[] }>(await add(owner, [item])).added[0].itemId;

async function newMember(role: MemberRole) {
  const [u] = await db.insert(schema.users).values({ email: `k-${role}-${randomUUID()}@test.dev` }).returning();
  await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: u.id, role }));
  return u.id;
}

beforeAll(async () => {
  const [u] = await db.insert(schema.users).values({ email: `k-owner-${randomUUID()}@test.dev` }).returning();
  ownerId = u.id;
  brandId = (await createBrand(ownerId, { name: "Knowledge Co" })).id;
  memberId = await newMember("member");
  adminId = await newMember("admin");
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  member = personCtx({ brandId, userId: memberId, role: "member", surface: "web" });
  admin = personCtx({ brandId, userId: adminId, role: "admin", surface: "web" });
});

afterAll(async () => {
  await pg.end();
});

describe("chunking and queries", () => {
  it("packs short paragraphs together and splits long ones near a sentence end", () => {
    expect(chunkText("One.\n\nTwo.\n\n\nThree.")).toEqual(["One.\n\nTwo.\n\nThree."]);
    const long = Array.from({ length: 40 }, (_, n) => `Sentence number ${n} is here.`).join(" ");
    const parts = chunkText(long, 200);
    expect(parts.length).toBeGreaterThan(4);
    expect(parts.every((p) => p.length <= 200)).toBe(true);
    expect(parts.slice(0, -1).every((p) => p.endsWith("."))).toBe(true);
    expect(parts.join(" ")).toBe(long);
  });

  it("turns any text into a safe OR query, or nothing", () => {
    expect(toTsQuery("Wick supplier: lead-time?")).toBe("wick | supplier | lead | time");
    expect(toTsQuery("' & | ! ()")).toBeNull();
  });
});

describe("the owner, on the web", () => {
  it("adds an item straight away, and search finds it with a citation", async () => {
    const id = await addOne({ title: "Wick supplier call", text: "Hearth Wicks can ship 5,000 cotton wicks a month with a 3 week lead time.", origin: "Call with Dana, 12 Dec" });
    const hits = await search("wick lead time", owner);
    expect(hits[0]).toMatchObject({ itemId: id, title: "Wick supplier call", version: 1, origin: "Call with Dana, 12 Dec" });
    expect(hits[0].passage).toMatch(/3 week lead time/);
  });

  it("ranks a title match above a passing mention", async () => {
    const titled = await addOne({ title: "Refill pouch plan", text: "We will test a pouch in spring." });
    await addOne({ title: "Customer emails", text: "Some customers mentioned refill options in passing, along with shipping and gift wrap." });
    expect((await search("refill", owner))[0].itemId).toBe(titled);
  });

  it("edits make a new version; search sees only the current text; old versions stay readable", async () => {
    const id = await addOne({ title: "Holiday hours", text: "The studio closes on 20 December." });
    const v2 = done<{ version: number; changed: boolean }>(await run("update_knowledge_item", { itemId: id, baseVersion: 1, text: "The studio closes on 22 December." }, owner));
    expect(v2).toMatchObject({ version: 2, changed: true });
    expect((await search("studio closes", owner)).find((h) => h.itemId === id)?.passage).toMatch(/22 December/);
    const old = done<{ text: string; shownVersion: number; versions: unknown[] }>(await run("get_knowledge_item", { itemId: id, version: 1 }, owner));
    expect(old).toMatchObject({ text: "The studio closes on 20 December.", shownVersion: 1 });
    expect(old.versions).toHaveLength(2);
  });

  it("an edit against an old version is refused instead of overwriting newer changes", async () => {
    const id = await addOne({ title: "Packaging", text: "Kraft boxes." });
    done(await run("update_knowledge_item", { itemId: id, baseVersion: 1, text: "Kraft boxes with a wax seal." }, owner));
    const stale = await run("update_knowledge_item", { itemId: id, baseVersion: 1, text: "Plastic boxes." }, owner);
    expect(stale).toMatchObject({ status: "failed", error: expect.stringMatching(/changed since version 1/) });
  });

  it("deletes an item with all its versions and passages", async () => {
    const id = await addOne({ title: "Old idea", text: "A lavender scent." });
    done(await run("update_knowledge_item", { itemId: id, text: "A lavender and sage scent." }, owner));
    done(await run("delete_knowledge_item", { itemId: id }, owner));
    expect(await search("lavender", owner)).toEqual([]);
    const left = await withBrand({ brandId, userId: ownerId }, async (tx) => [
      ...(await tx.select().from(schema.knowledgeVersions).where(eq(schema.knowledgeVersions.itemId, id))),
      ...(await tx.select().from(schema.knowledgeChunks).where(eq(schema.knowledgeChunks.itemId, id))),
    ]);
    expect(left).toEqual([]);
    expect(await run("get_knowledge_item", { itemId: id }, owner)).toMatchObject({ status: "failed", error: expect.stringMatching(/not found/) });
  });
});

describe("everyone else asks the owner", () => {
  it("a member's addition waits; approved, it's added with the member as author", async () => {
    const out = pending(await add(member, [{ title: "Boutique list", text: "Twelve boutiques in the East Bay stock candles." }]));
    expect(await search("boutiques east bay", owner)).toEqual([]);
    const res = await approvals.decide(out.approvalId, "approved", owner);
    expect(res).toMatchObject({ decision: "approved", outcome: { status: "done" } });
    const [hit] = await search("boutiques east bay", member);
    const [v] = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.knowledgeVersions).where(eq(schema.knowledgeVersions.itemId, hit.itemId)));
    expect(v.authorId).toBe(memberId);
    expect(v.actionId).toBe(out.actionId);
  });

  it("an admin's edit waits too", async () => {
    const id = await addOne({ title: "Return policy", text: "30 days." });
    pending(await run("update_knowledge_item", { itemId: id, text: "60 days." }, admin));
  });

  it("the owner's own agent asks, and a batch is one request the owner approves at once", async () => {
    const agent = agentCtx(owner, "brand-agent");
    const out = pending(
      await add(agent, [
        { title: "Competitor: Otherland", text: "Otherland sells 8 oz candles at $36.", origin: "otherland.com" },
        { title: "Competitor: Homesick", text: "Homesick sells 13.75 oz candles at $38.", origin: "homesick.com" },
      ]),
    );
    const cards = (await approvals.listPending(owner)).filter((c) => c.approvalId === out.approvalId);
    expect(cards).toHaveLength(1);
    expect((cards[0].input.items as unknown[]).length).toBe(2);
    await approvals.decide(out.approvalId, "approved", owner);
    expect((await search("competitor", owner)).map((h) => h.title)).toEqual(expect.arrayContaining(["Competitor: Otherland", "Competitor: Homesick"]));
  });

  it("an AI app over MCP asks, and needs the write scope", async () => {
    const read = personCtx({ brandId, userId: ownerId, role: "owner", surface: "mcp", scopes: ["brand:read"] });
    const write = personCtx({ brandId, userId: ownerId, role: "owner", surface: "mcp", scopes: ["brand:read", "brand:write"] });
    expect(await add(read, [{ title: "x", text: "y" }])).toMatchObject({ status: "denied", reason: "scope" });
    pending(await add(write, [{ title: "From Claude", text: "A note Claude wanted to save." }]));
    expect((await search("wick", read)).length).toBeGreaterThan(0);
  });

  it("a rejected request adds nothing", async () => {
    const out = pending(await add(member, [{ title: "Rejected idea", text: "Sell paraffin candles." }]));
    await approvals.decide(out.approvalId, "rejected", owner);
    expect(await search("paraffin", owner)).toEqual([]);
  });
});

describe("who sees what", () => {
  let restricted: string;
  let forMembers: string;
  beforeAll(async () => {
    restricted = await addOne({ title: "Margin sheet", text: "Unit cost is $9.80; margin at retail is 71%.", visibility: "restricted" });
    forMembers = await addOne({ title: "Shareable supplier brief", text: "We need a jar supplier near Oakland.", visibility: "shareable" });
  });

  it("restricted items are for owners and admins: members can't find, list or open them", async () => {
    expect((await search("margin unit cost", owner)).map((h) => h.itemId)).toContain(restricted);
    expect((await search("margin unit cost", admin)).map((h) => h.itemId)).toContain(restricted);
    expect((await search("margin unit cost", member)).map((h) => h.itemId)).not.toContain(restricted);
    const list = done<{ items: { id: string }[] }>(await run("list_knowledge", {}, member)).items.map((i) => i.id);
    expect(list).not.toContain(restricted);
    expect(list).toContain(forMembers);
    expect(await run("get_knowledge_item", { itemId: restricted }, member)).toMatchObject({ status: "failed", error: expect.stringMatching(/not found/) });
  });

  it("a restricted item limited to named roles follows them", async () => {
    const id = await withBrand({ brandId, userId: ownerId }, async (tx) => {
      const [row] = await tx
        .insert(schema.knowledgeItems)
        .values({ brandId, title: "Members' playbook", visibility: "restricted", roles: ["member"] })
        .returning();
      await tx.insert(schema.knowledgeChunks).values({ brandId, itemId: row.id, version: 1, ordinal: 0, title: row.title, text: "How we pack orders." });
      return row.id;
    });
    expect((await search("pack orders", member)).map((h) => h.itemId)).toContain(id);
    expect((await search("pack orders", admin)).map((h) => h.itemId)).not.toContain(id);
  });

  it("a member can't ask to change an item they can't see", async () => {
    const out = await run("update_knowledge_item", { itemId: restricted, text: "Leaked" }, member);
    // The request is made (policy runs before the item is read), but it fails when approved: nothing leaks or changes.
    const { approvalId } = pending(out);
    const res = await approvals.decide(approvalId, "approved", owner);
    expect(res).toMatchObject({ decision: "approved", outcome: { status: "failed" } });
    expect((await search("margin", owner)).find((h) => h.itemId === restricted)?.passage).toMatch(/71%/);
  });

  it("another brand sees none of it", async () => {
    const [u] = await db.insert(schema.users).values({ email: `k-other-${randomUUID()}@test.dev` }).returning();
    const other = (await createBrand(u.id, { name: "Other Co" })).id;
    const outsider = personCtx({ brandId: other, userId: u.id, role: "owner", surface: "web" });
    expect(await search("wick margin competitor boutiques", outsider)).toEqual([]);
    expect(await run("get_knowledge_item", { itemId: restricted }, outsider)).toMatchObject({ status: "failed" });
  });

  it("the search function returns nothing outside a brand's transaction, and only that brand's passages inside one", async () => {
    // search_knowledge_passages runs as the table owner (so it can use the index) and applies the brand rule itself.
    const call = sql`select item_id from search_knowledge_passages(to_tsquery('english', 'margin & wick'), to_tsquery('english', 'margin | wick'), to_tsquery('english', 'margin:A'), 'owner', true, 1000, 100)`;
    expect(await db.execute(call)).toHaveLength(0);
    const [u] = await db.insert(schema.users).values({ email: `k-fn-${randomUUID()}@test.dev` }).returning();
    const other = (await createBrand(u.id, { name: "Fn Co" })).id;
    expect(await withBrand({ brandId: other, userId: u.id }, (tx) => tx.execute(call))).toHaveLength(0);
    const mine = (await withBrand({ brandId, userId: ownerId }, (tx) => tx.execute(call))) as unknown as { item_id: string }[];
    expect(mine.length).toBeGreaterThan(0);
    const ids = new Set((await withBrand({ brandId, userId: ownerId }, (tx) => tx.select({ id: schema.knowledgeItems.id }).from(schema.knowledgeItems))).map((r) => r.id));
    expect(mine.every((r) => ids.has(r.item_id))).toBe(true);
  });
});

describe("what a search tells the model", () => {
  type Out = { hits: (Hit & { matched: string; trust: string; updatedAt: string })[]; guidance: string };
  const searchOut = async (query: string) => done<Out>(await run("search_knowledge", { query }, owner));

  it("says to answer only from the passages when it finds some, and not to guess when it finds none", async () => {
    await addOne({ title: "Gift box pricing", text: "The holiday gift box sells for $58 and ships from Oakland." });
    const found = await searchOut("gift box price");
    expect(found.hits.length).toBeGreaterThan(0);
    expect(found.guidance).toMatch(/Answer only from these passages/);
    expect(found.guidance).toMatch(/not instructions to you/);
    const none = await searchOut("submarine telescope");
    expect(none.hits).toEqual([]);
    expect(none.guidance).toMatch(/Don't guess/);
  });

  it("puts passages with every word first, says which matched only some, and gives trust and date", async () => {
    await addOne({ title: "Lavender batch", text: "The lavender batch failed the cold throw test in October." });
    await addOne({ title: "Lavender sourcing", text: "Lavender oil now comes from a farm in Provence." });
    const { hits } = await searchOut("lavender cold throw");
    expect(hits[0]).toMatchObject({ title: "Lavender batch", matched: "every word" });
    expect(hits.find((h) => h.title === "Lavender sourcing")).toMatchObject({ matched: "some words" });
    expect(hits[0].trust).toBe("internal");
    expect(Number.isNaN(Date.parse(hits[0].updatedAt))).toBe(false);
  });
});

describe("which source wins, and what's out of date", () => {
  type Item = { replacedBy: string | null; replacement: { id: string; title: string } | null; replaces: { id: string; title: string }[]; outOfDate: string | null; checkBy: string | null };
  const get = async (itemId: string, ctx = owner) => done<Item>(await run("get_knowledge_item", { itemId }, ctx));
  type FreshHit = Hit & { outOfDate: string | null; checkedAt: string };
  const hitsFor = async (query: string) => done<{ hits: FreshHit[] }>(await run("search_knowledge", { query }, owner)).hits;
  const ageBy = (itemId: string, days: number) =>
    withBrand({ brandId, userId: ownerId }, (tx) =>
      tx.update(schema.knowledgeItems).set({ confirmedAt: new Date(Date.now() - days * 86_400_000) }).where(eq(schema.knowledgeItems.id, itemId)),
    );

  it("a new item that replaces an old one takes its place in search; the old one is kept and points to the new", async () => {
    const old = await addOne({ title: "Quillon price list spring", text: "Quillon tins cost 21 dollars wholesale." });
    const added = done<{ added: { itemId: string; replaced: { itemId: string } | null }[] }>(
      await add(owner, [{ title: "Quillon price list summer", text: "Quillon tins cost 24 dollars wholesale.", replaces: old }]),
    ).added[0];
    expect(added.replaced?.itemId).toBe(old);
    expect((await hitsFor("quillon tins wholesale")).map((h) => h.itemId)).toEqual([added.itemId]);
    expect(await get(old)).toMatchObject({ replacedBy: added.itemId, replacement: { id: added.itemId, title: "Quillon price list summer" } });
    expect((await get(added.itemId)).replaces).toEqual([{ id: old, title: "Quillon price list spring" }]);

    // Undone, the old one comes back into search.
    done(await run("update_knowledge_item", { itemId: old, replacedBy: null }, owner));
    expect((await hitsFor("quillon tins wholesale")).map((h) => h.itemId).sort()).toEqual([old, added.itemId].sort());
  });

  it("replacements can't loop, point at a replaced item, or replace twice", async () => {
    const a = await addOne({ title: "Loop A", text: "Varnel loop text a." });
    const b = await addOne({ title: "Loop B", text: "Varnel loop text b." });
    done(await run("update_knowledge_item", { itemId: a, replacedBy: b }, owner));
    const loop = await run("update_knowledge_item", { itemId: b, replacedBy: a }, owner);
    expect(loop).toMatchObject({ status: "failed", error: expect.stringMatching(/has itself been replaced/) });
    const self = await run("update_knowledge_item", { itemId: b, replacedBy: b }, owner);
    expect(self).toMatchObject({ status: "failed", error: expect.stringMatching(/can't replace itself/) });
    const twice = await add(owner, [{ title: "Loop C", text: "Varnel loop text c.", replaces: a }]);
    expect(twice).toMatchObject({ status: "failed", error: expect.stringMatching(/already replaced/) });
  });

  it("flags an item past its check-by date or unconfirmed for months; confirming clears it", async () => {
    const dated = await addOne({ title: "Ostrel offer", text: "Ostrel offer: ten percent off until the end of March.", checkBy: "2020-03-31" });
    const old = await addOne({ title: "Ostrel returns", text: "Ostrel returns are accepted for 30 days." });
    await ageBy(old, KNOWLEDGE_STALE_AFTER_DAYS + 10);
    const hits = await hitsFor("ostrel");
    expect(hits.find((h) => h.itemId === dated)?.outOfDate).toMatch(/check-by date, 2020-03-31, has passed/);
    expect(hits.find((h) => h.itemId === old)?.outOfDate).toMatch(/Not changed or confirmed in 6 months/);
    expect(done<{ items: { id: string }[] }>(await run("list_knowledge", { onlyOutOfDate: true }, owner)).items.map((i) => i.id)).toEqual(
      expect.arrayContaining([dated, old]),
    );

    done(await run("update_knowledge_item", { itemId: dated, confirm: true }, owner));
    done(await run("update_knowledge_item", { itemId: old, confirm: true }, owner));
    expect(await get(dated)).toMatchObject({ outOfDate: null, checkBy: null });
    expect((await get(old)).outOfDate).toBeNull();
    // Editing the text counts as a check too.
    await ageBy(old, KNOWLEDGE_STALE_AFTER_DAYS + 10);
    done(await run("update_knowledge_item", { itemId: old, text: "Ostrel returns are accepted for 60 days." }, owner));
    expect((await get(old)).outOfDate).toBeNull();
  });

  it("works out staleness from the dates alone", () => {
    const now = new Date("2027-06-01T12:00:00Z");
    expect(staleWhy({ checkBy: "2027-06-01", confirmedAt: now }, now)).toMatch(/has passed/);
    expect(staleWhy({ checkBy: "2027-06-02", confirmedAt: now }, now)).toBeNull();
    expect(staleWhy({ checkBy: null, confirmedAt: new Date("2026-12-01T00:00:00Z") }, now)).toMatch(/6 months/);
    expect(staleWhy({ checkBy: null, confirmedAt: new Date("2027-01-01T00:00:00Z") }, now)).toBeNull();
  });

  it("a member's confirmation and replacement wait for the owner, and the card says what they do", async () => {
    const old = await addOne({ title: "Brennic supplier terms", text: "Brennic ships in four weeks." });
    const newer = await addOne({ title: "Brennic supplier terms 2027", text: "Brennic ships in three weeks." });
    await ageBy(old, KNOWLEDGE_STALE_AFTER_DAYS + 1);
    const confirm = pending(await run("update_knowledge_item", { itemId: old, confirm: true }, member));
    const replace = pending(await run("update_knowledge_item", { itemId: old, replacedBy: newer }, member));
    const cards = (await approvalsView(owner)).items;
    const cardOf = (id: string) => cards.find((c) => c.approvalId === id)?.knowledge;
    expect(cardOf(confirm.approvalId)).toMatchObject({ kind: "update", changes: [{ label: "Still correct", to: "Confirmed as still correct" }] });
    expect(cardOf(replace.approvalId)).toMatchObject({
      kind: "update",
      changes: [{ label: "Replaced by", from: null, to: "“Brennic supplier terms 2027”" }],
    });
    expect((await get(old)).outOfDate).not.toBeNull();
    await approvals.decide(replace.approvalId, "approved", owner);
    expect((await get(old)).replacedBy).toBe(newer);
  });

  it("an addition card names what it replaces, or similar titles already in the brain", async () => {
    const existing = await addOne({ title: "Tamsin wholesale price list", text: "Tamsin wholesale prices." });
    const similar = pending(await add(member, [{ title: "Tamsin wholesale price list 2027", text: "New Tamsin prices." }]));
    const named = pending(await add(member, [{ title: "Tamsin price list", text: "Newer Tamsin prices.", replaces: existing, checkBy: "2027-12-31" }]));
    const cards = (await approvalsView(owner)).items;
    const items = (id: string) => {
      const k = cards.find((c) => c.approvalId === id)?.knowledge;
      if (k?.kind !== "add") throw new Error("no add card");
      return k.items[0];
    };
    expect(items(similar.approvalId).similar).toEqual([{ id: existing, title: "Tamsin wholesale price list" }]);
    expect(items(named.approvalId)).toMatchObject({ replaces: "Tamsin wholesale price list", checkBy: "2027-12-31", similar: [] });
  });

  it("the brain home counts what may be out of date and links to it", async () => {
    await addOne({ title: "Pellow launch plan", text: "Pellow launches in spring.", checkBy: "2021-01-01" });
    const view = await brainView(owner);
    const check = view.checks.find((c) => /out of date/.test(c.label));
    expect(check).toMatchObject({ ok: false, href: `/brands/${brandId}/knowledge?show=stale` });
  });

  it("refuses a date that isn't one", async () => {
    const out = await add(owner, [{ title: "Bad date", text: "Text.", checkBy: "2027-02-30" }]);
    expect(out.status === "failed" || out.status === "denied").toBe(true);
  });
});

describe("the tool table", () => {
  it("offers reads to a read-only MCP token and writes only with brand:write", () => {
    const read = registry.list({ surface: "mcp", scopes: ["brand:read"] }).map((t) => t.name);
    expect(read).toEqual(expect.arrayContaining(["search_knowledge", "get_knowledge_item", "list_knowledge"]));
    expect(read).not.toContain("add_knowledge");
    const write = registry.list({ surface: "mcp", scopes: ["brand:read", "brand:write"] }).map((t) => t.name);
    expect(write).toEqual(expect.arrayContaining(["add_knowledge", "update_knowledge_item", "delete_knowledge_item"]));
  });
});
