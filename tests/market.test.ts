import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { count, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { agentCtx, personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { composeSnapshot } from "@/lib/market/template";
import type { PageResult } from "@/lib/research/fetch-page";
import { knowledgeCardOf } from "@/lib/surfaces/knowledge";
import { createMcpServer } from "@/lib/surfaces/mcp";
import { approvals, runner } from "@/lib/system";

/** M4 market snapshot: every source checked before the owner sees it, saved as one knowledge item, and the token budget. */

const REPORT = "https://report.example/candles-2026";
const PRESS = "https://press.example/soy";
const PAGES = new Map<string, PageResult>([
  [REPORT, { ok: true, url: REPORT, text: "The US candle market was worth $3.6 billion in 2025. Soy and other plant waxes made up 28% of sales." }],
  [PRESS, { ok: true, url: PRESS, text: "Shoppers under 40 now buy most candles online, mainly on Amazon and brand stores." }],
]);
vi.mock("@/lib/research/fetch-page", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/research/fetch-page")>();
  return { ...real, fetchPage: vi.fn(async (url: string) => PAGES.get(url) ?? { ok: false, url, reason: "the page couldn't be loaded" }) };
});

let brandId: string;
let ownerId: string;
let leoId: string;
let owner: Ctx;
let leoClaude: Ctx;
const tag = randomUUID().slice(0, 8);

const run = (tool: string, input: unknown, ctx: Ctx) => runner.run(tool, input, ctx, { idempotencyKey: randomUUID() });
const user = async (email: string, name: string) => (await db.insert(schema.users).values({ email, name }).returning())[0].id;

const FINDINGS = [
  { section: "size", claim: "US candles: $3.6 billion in 2025", quote: "The US candle market was worth $3.6 billion in 2025.", url: REPORT, sourceDate: "2026" },
  { section: "size", claim: "Plant waxes are 28% of sales", quote: "Soy and other plant waxes made up 28% of sales.", url: REPORT },
  { section: "channels", claim: "Under-40s buy mostly online", quote: "Shoppers under 40 now buy most candles online", url: PRESS },
] as const;

beforeAll(async () => {
  ownerId = await user(`m-owner-${tag}@test.dev`, "Maya");
  brandId = (await createBrand(ownerId, { name: "Market Co" })).id;
  leoId = await user(`m-leo-${tag}@test.dev`, "Leo");
  await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: leoId, role: "member" }));
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  leoClaude = agentCtx(personCtx({ brandId, userId: leoId, role: "member", surface: "mcp", scopes: ["brand:read", "brand:write"] }), `mcp:client-${tag}`);
});

afterAll(async () => {
  await sql.end();
});

describe("the template (no database)", () => {
  it("puts each finding under its section with a numbered source, and asks to be checked in 6 months", () => {
    const s = composeSnapshot({ market: "US soy candles", summary: "A big, slow market.", findings: [...FINDINGS] }, new Date("2026-12-18T12:00:00Z"));
    expect(s).toMatchObject({ title: "Market snapshot: US soy candles", checkBy: "2027-06-18", origin: "Market research, 2 sources, checked 2026-12-18" });
    expect(s.text).toContain("MARKET SIZE\n- US candles: $3.6 billion in 2025 [1]\n  \"The US candle market was worth $3.6 billion in 2025.\"");
    expect(s.text).toContain("- Under-40s buy mostly online [2]");
    expect(s.text).toContain("RISKS\n- Nothing found yet.");
    expect(s.text).toContain("[1] report.example, 2026: https://report.example/candles-2026");
  });
});

describe("market snapshot tools", () => {
  it("refuses a snapshot whose quote or number isn't on the page, before the owner sees anything", async () => {
    const bad = await run(
      "save_snapshot",
      {
        market: "US soy candles",
        summary: "x",
        findings: [
          { ...FINDINGS[0], claim: "US candles: $4.1 billion in 2025" },
          { ...FINDINGS[2], quote: "Everyone buys candles online" },
        ],
      },
      leoClaude,
    );
    expect(bad).toMatchObject({ status: "denied", reason: "invalid_input" });
    expect((bad as { message: string }).message).toMatch(/finding 1 .*4\.1 in the claim isn't in the quote; finding 2 .*the quote isn't on the page/);
    const [{ n }] = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select({ n: count() }).from(schema.actions).where(eq(schema.actions.tool, "save_snapshot")));
    expect(n).toBe(0);
  });

  it("sends a checked snapshot to the owner; approved, it's one knowledge item start_market_snapshot finds", async () => {
    const out = await run("save_snapshot", { market: "US soy candles", summary: "A big market where plant wax is growing.", findings: [...FINDINGS] }, leoClaude);
    expect(out.status).toBe("pending_approval");
    const { approvalId } = out as { approvalId: string };
    // The owner's card shows the whole snapshot, sources included, not just its first lines.
    const [pending] = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.actions).where(eq(schema.actions.tool, "save_snapshot")));
    const card = await withBrand({ brandId, userId: ownerId }, (tx) => knowledgeCardOf(tx, owner, { tool: "save_snapshot", input: pending.input as Record<string, unknown> }));
    expect(card).toMatchObject({ kind: "add", items: [{ title: "Market snapshot: US soy candles", checkBy: expect.any(String) }] });
    const [it] = (card as { items: { text: string; fullText: string | null }[] }).items;
    expect(it.fullText).toContain("[2] press.example: https://press.example/soy");
    expect(card).toMatchObject({ items: [{ unchecked: false }] });

    // The same facts sent as plain knowledge were never checked: the owner's card says so.
    const plain = (text: string, origin?: string) =>
      withBrand({ brandId, userId: ownerId }, (tx) => knowledgeCardOf(tx, owner, { tool: "add_knowledge", input: { items: [{ title: "Candle prices", text, origin }] } }));
    expect(await plain("Boy Smells: $48", "https://boysmells.example/holiday")).toMatchObject({ items: [{ unchecked: true }] });
    expect(await plain("Otherland is $20 (see www.otherland.example)")).toMatchObject({ items: [{ unchecked: true }] });
    expect(await plain("Our supplier call notes", "Maya, 12 Dec")).toMatchObject({ items: [{ unchecked: false }] });
    const decided = await approvals.decide(approvalId, "approved", owner);
    expect(decided).toMatchObject({ decision: "approved", outcome: { status: "done", output: { title: "Market snapshot: US soy candles" } } });
    const [item] = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.knowledgeItems).where(eq(schema.knowledgeItems.brandId, brandId)));
    expect(item).toMatchObject({ title: "Market snapshot: US soy candles", visibility: "brand", kind: "document" });
    const [version] = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.knowledgeVersions).where(eq(schema.knowledgeVersions.itemId, item.id)));
    expect(version.text).toContain("Every quote was found on its page on");

    const started = await run("start_market_snapshot", {}, leoClaude);
    expect(started).toMatchObject({ status: "done", output: { existing: [{ title: "Market snapshot: US soy candles" }] } });
  });
});

describe("token budget", () => {
  const TOOLS = ["start_market_snapshot", "save_snapshot"];

  it("the market tools stay small", async () => {
    const server = createMcpServer({ userId: leoId, clientId: "av_test", clientName: "Test", scopes: ["brand:read", "brand:write"] });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const tools = (await client.listTools()).tools.filter((t) => TOOLS.includes(t.name));
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    const sizes = Object.fromEntries(tools.map((t) => [t.name, JSON.stringify(t).length]));
    expect(Object.values(sizes).reduce((x, y) => x + y, 0), JSON.stringify(sizes)).toBeLessThanOrEqual(4_000);
    for (const t of tools) expect((t.description ?? "").length, t.name).toBeLessThanOrEqual(200);
    await client.close();
  });
});
