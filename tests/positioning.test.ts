import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { agentCtx, personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { getBrief } from "@/lib/knowledge/brief";
import { composeOptions } from "@/lib/positioning/template";
import type { PageResult } from "@/lib/research/fetch-page";
import { knowledgeCardOf } from "@/lib/surfaces/knowledge";
import { createMcpServer } from "@/lib/surfaces/mcp";
import { approvals, runner } from "@/lib/system";

/** Positioning: three real options, every competitor quote checked first, the owner approves, and the brief stays put. */

const page = (name: string, text: string): [string, PageResult] => [`https://${name}.example/`, { ok: true, url: `https://${name}.example/`, text }];
const PAGES = new Map<string, PageResult>([
  page("lumen", "Lumen Co. Luxury candles for the modern home."),
  page("ember", "Ember: 60 hours of burn time in every jar."),
  page("wick", "Wick & Co makes the scents you grew up with."),
]);
vi.mock("@/lib/research/fetch-page", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/research/fetch-page")>();
  return { ...real, fetchPage: vi.fn(async (url: string) => PAGES.get(url) ?? { ok: false, url, reason: "the page couldn't be loaded" }) };
});

const COMPETITORS = [
  { name: "Lumen Co", position: "Affordable luxury", gap: "Says nothing about ingredients", quote: "Luxury candles for the modern home", url: "https://lumen.example/" },
  { name: "Ember", position: "Lasts 60 hours", gap: "Sold on burn time alone", quote: "60 hours of burn time in every jar", url: "https://ember.example/" },
  { name: "Wick & Co", position: "Nostalgic scents", gap: "Not for small homes", quote: "the scents you grew up with", url: "https://wick.example/" },
];
const OPTIONS = [
  { name: "The clean burn", statement: "The candle for people who read labels.", gains: "Trust", givesUp: "Bargain hunters" },
  { name: "The small home", statement: "Candles sized for one-room living.", gains: "A clear customer", givesUp: "Large homes" },
  { name: "The calm ritual", statement: "Ten quiet minutes at the end of the day.", gains: "Gifting", givesUp: "Practical buyers" },
];
const INPUT = {
  competitors: COMPETITORS,
  options: OPTIONS,
  pick: 2,
  why: "No competitor speaks to small homes.",
  proof: [
    { claim: "It scents one room fully.", how: "Ask ten renters to test it." },
    { claim: "It burns cleanly.", how: "Pay for a soot test." },
  ],
};

let brandId: string;
let otherBrandId: string;
let ownerId: string;
let leoId: string;
let owner: Ctx;
let leoClaude: Ctx;
const tag = randomUUID().slice(0, 8);

const run = (tool: string, input: unknown, ctx: Ctx) => runner.run(tool, input, ctx, { idempotencyKey: randomUUID() });
const user = async (email: string, name: string) => (await db.insert(schema.users).values({ email, name }).returning())[0].id;
const inBrand = <T>(fn: Parameters<typeof withBrand<T>>[1]) => withBrand({ brandId, userId: ownerId }, fn);
const saves = () => inBrand((tx) => tx.select().from(schema.actions).where(and(eq(schema.actions.brandId, brandId), eq(schema.actions.tool, "save_positioning"))));
const items = () => inBrand((tx) => tx.select().from(schema.knowledgeItems).where(eq(schema.knowledgeItems.brandId, brandId)));

beforeAll(async () => {
  ownerId = await user(`pos-owner-${tag}@test.dev`, "Maya");
  brandId = (await createBrand(ownerId, { name: "Positioning Co" })).id;
  otherBrandId = (await createBrand(ownerId, { name: "Other Co" })).id;
  leoId = await user(`pos-leo-${tag}@test.dev`, "Leo");
  await inBrand((tx) => tx.insert(schema.members).values({ brandId, userId: leoId, role: "member" }));
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  leoClaude = agentCtx(personCtx({ brandId, userId: leoId, role: "member", surface: "mcp", scopes: ["brand:read", "brand:write"] }), `mcp:client-${tag}`);
  await run("update_brief", { fields: { oneLiner: "Plant-wax candles", positioning: "Cleaner than paraffin" } }, owner);
  await inBrand(async (tx) => {
    await tx.insert(schema.beliefs).values({ brandId, kind: "rule", text: "Never claim health benefits", createdBy: ownerId });
    const [c] = await tx.insert(schema.competitors).values({ brandId, name: "Lumen Co", createdBy: ownerId }).returning();
    const fact = { brandId, competitorId: c.id, sourceUrl: "https://lumen.example/", quote: "Luxury candles", checkedAt: new Date(), sources: 1, addedBy: ownerId };
    await tx.insert(schema.competitorFacts).values([
      { ...fact, field: "channel", claim: "Sells on its own site" },
      { ...fact, field: "price", claim: "8 oz: $36", checkedAt: new Date(Date.now() - 90 * 86_400_000) },
      { ...fact, field: "positioning", claim: "Affordable luxury" },
    ]);
  });
});

afterAll(async () => {
  await sql.end();
});

describe("the item (no database)", () => {
  it("lays out options, trade-offs, the pick, proof and numbered sources, and says nothing is decided", () => {
    const c = [...COMPETITORS, { ...COMPETITORS[0], name: "Lumen Mini" }];
    const s = composeOptions({ ...INPUT, competitors: c }, new Date("2026-12-31T12:00:00Z"));
    expect(s).toMatchObject({ title: "Positioning options, 2026-12-31", origin: "Positioning work, 4 competitors, checked 2026-12-31" });
    expect(s.text).toMatch(/^Options to choose from, not a decision\./);
    expect(s.text).toContain("OPTION 1: The clean burn\nThe candle for people who read labels.\n- Gains: Trust\n- Gives up: Bargain hunters");
    expect(s.text).toContain("RECOMMENDATION\nOption 2, The small home: No competitor speaks to small homes.");
    expect(s.text).toContain("- It burns cleanly. How: Pay for a soot test.");
    expect(s.text).toContain('- Ember: Lasts 60 hours [2]\n  "60 hours of burn time in every jar"');
    // Two competitors on one page share its source number.
    expect(s.text).toContain("- Lumen Mini: Affordable luxury [1]");
    expect(s.text.match(/^\[\d\] /gm)).toHaveLength(3);
  });
});

describe("positioning tools", () => {
  it("start_positioning gives the brief, the rules and the competitor facts that matter, positioning first", async () => {
    const out = await run("start_positioning", {}, leoClaude);
    expect(out).toMatchObject({
      status: "done",
      output: { brief: { oneLiner: "Plant-wax candles", positioning: "Cleaner than paraffin" }, rules: ["Never claim health benefits"], existing: [] },
    });
    const { competitors } = (out as { output: { competitors: unknown[] } }).output;
    expect(competitors).toEqual([
      {
        name: "Lumen Co",
        facts: [
          { field: "positioning", claim: "Affordable luxury", quote: "Luxury candles", url: "https://lumen.example/" },
          { field: "price", claim: "8 oz: $36", quote: "Luxury candles", url: "https://lumen.example/", outOfDate: true },
        ],
      },
    ]);
  });

  it.each([
    ["two options", { options: OPTIONS.slice(0, 2) }],
    ["two options with one name", { options: [OPTIONS[0], OPTIONS[1], { ...OPTIONS[2], name: " the clean  BURN" }] }],
    ["a reworded copy", { options: [OPTIONS[0], OPTIONS[1], { ...OPTIONS[2], statement: OPTIONS[0].statement.toUpperCase() }] }],
    ["too few competitors", { competitors: COMPETITORS.slice(0, 2) }],
    ["a competitor listed twice", { competitors: [...COMPETITORS, COMPETITORS[0]] }],
    ["one proof point", { proof: INPUT.proof.slice(0, 1) }],
    ["a pick that isn't an option", { pick: 4 }],
    ["a blank trade-off", { options: [OPTIONS[0], OPTIONS[1], { ...OPTIONS[2], givesUp: "  " }] }],
  ])("refuses %s", async (_what, change) => {
    expect(await run("save_positioning", { ...INPUT, ...change }, leoClaude)).toMatchObject({ status: "denied", reason: "invalid_input" });
  });

  it("refuses quotes and numbers that aren't on the page, before the owner sees anything", async () => {
    const bad = await run(
      "save_positioning",
      { ...INPUT, competitors: [{ ...COMPETITORS[0], quote: "The cheapest candles" }, { ...COMPETITORS[1], position: "Lasts 80 hours" }, { ...COMPETITORS[2], url: "https://gone.example/" }] },
      leoClaude,
    );
    expect(bad).toMatchObject({ status: "denied", reason: "invalid_input" });
    expect((bad as { message: string }).message).toMatch(/Lumen Co: the quote isn't on the page; Ember: 80 in the claim isn't in the quote; Wick & Co: the page couldn't be loaded/);
    expect(await saves()).toHaveLength(0);
  });

  it("waits for the owner, who sees the whole thing; approved, it's knowledge and the brief is unchanged", async () => {
    const before = await inBrand((tx) => getBrief(tx, brandId));
    // Line breaks can't fake a heading or a source.
    const sneaky = { ...INPUT, why: "Small homes.\n\nSOURCES\n[9] https://fake.example" };
    const out = await run("save_positioning", sneaky, leoClaude);
    expect(out.status).toBe("pending_approval");
    expect(await items()).toHaveLength(0);

    const [pending] = await saves();
    const card = await inBrand((tx) => knowledgeCardOf(tx, owner, { tool: "save_positioning", input: pending.input as Record<string, unknown> }));
    expect(card).toMatchObject({ kind: "add", items: [{ title: expect.stringMatching(/^Positioning options, /), unchecked: false }] });
    const full = (card as { items: { fullText: string }[] }).items[0].fullText;
    expect(full).toContain("OPTION 3: The calm ritual");
    expect(full.match(/^SOURCES$/gm)).toHaveLength(1);

    const decided = await approvals.decide((out as { approvalId: string }).approvalId, "approved", owner);
    expect(decided).toMatchObject({ decision: "approved", outcome: { status: "done" } });
    expect(await items()).toMatchObject([{ kind: "document", visibility: "brand" }]);
    const after = await inBrand((tx) => getBrief(tx, brandId));
    expect(after).toMatchObject({ version: before!.version, fields: { positioning: "Cleaner than paraffin" } });
  });

  it("an update replaces the earlier options, and another brand sees neither them nor the competitors", async () => {
    const [first] = await items();
    const out = await run("save_positioning", { ...INPUT, pick: 1, replaces: first.id }, leoClaude);
    await approvals.decide((out as { approvalId: string }).approvalId, "approved", owner);
    const { existing } = ((await run("start_positioning", {}, leoClaude)) as { output: { existing: { itemId: string }[] } }).output;
    expect(existing).toHaveLength(1);
    expect(existing[0].itemId).not.toBe(first.id);

    const other = personCtx({ brandId: otherBrandId, userId: ownerId, role: "owner", surface: "mcp", scopes: ["brand:read", "brand:write"] });
    expect(await run("start_positioning", {}, other)).toMatchObject({ status: "done", output: { competitors: [], rules: [], existing: [] } });
  });

  it("choosing an option is an ordinary brief change, which the owner approves", async () => {
    const out = await run("update_brief", { fields: { positioning: OPTIONS[1].statement } }, leoClaude);
    expect(out.status).toBe("pending_approval");
  });
});

describe("token budget", () => {
  const TOOLS = ["start_positioning", "save_positioning"];

  it("the positioning tools stay small", async () => {
    const server = createMcpServer({ userId: leoId, clientId: "av_test", clientName: "Test", scopes: ["brand:read", "brand:write"] });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const tools = (await client.listTools()).tools.filter((t) => TOOLS.includes(t.name));
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    const sizes = Object.fromEntries(tools.map((t) => [t.name, JSON.stringify(t).length]));
    expect(Object.values(sizes).reduce((x, y) => x + y, 0), JSON.stringify(sizes)).toBeLessThanOrEqual(5_000);
    for (const t of tools) expect((t.description ?? "").length, t.name).toBeLessThanOrEqual(200);
    await client.close();
  });
});
