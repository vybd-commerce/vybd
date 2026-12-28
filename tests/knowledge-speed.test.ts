import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { searchItems, toTsQuery } from "@/lib/knowledge/store";
import { createMcpServer } from "@/lib/surfaces/mcp";
import { runner } from "@/lib/system";

/**
 * Knowledge search speed (M2): one brand with 10,000 items (20,000 passages of realistic text) must still answer
 * a search quickly, measured three ways: the database query alone, the search_knowledge tool (policy and audit
 * included), and a full MCP tool call. Fails if any gets slow, so a later change can't quietly slow search down.
 * Everything it adds is deleted at the end.
 *
 * Laptop numbers, in-process: no network, one caller at a time. The hosted load test comes in Phase 2.
 */

const ITEMS = 10_000;
const CHUNKS_PER_ITEM = 2;
const WORDS_PER_CHUNK = 170; // about 1,100 characters, like a real passage
/**
 * 95th-percentile budgets, in ms. Generous for a laptop; the point is to catch a change that makes search slow.
 * Shared CI runners are about 2x slower than a laptop (107 ms against 50 ms on GitHub, 2026-12-28), so CI gets 3x.
 */
const SCALE = process.env.CI ? 3 : 1;
const BUDGET = { query: 50 * SCALE, tool: 100 * SCALE, mcp: 150 * SCALE };

const OWNER_URL = process.env.TEST_DATABASE_URL_OWNER ?? "postgres://vybd:vybd@localhost:5434/vybd_test";

/**
 * Words, most common first. Text draws from it with a skew toward the front (like real language), so common
 * words match thousands of passages, the worst case for ranking, and rare ones match a handful.
 */
function vocabulary() {
  const brand = ["candle", "wax", "soy", "wick", "jar", "scent", "label", "order", "supplier", "price", "shipping", "retail", "customer", "refill", "winter", "collection", "launch", "margin", "stockist", "oakland"];
  const syll = ["ka", "lo", "mi", "ren", "tor", "sa", "vel", "un", "dri", "po", "zen", "ark", "lu", "mer", "ost", "fi", "gan", "hel", "is", "jor"];
  const made: string[] = [];
  for (const a of syll) for (const b of syll) for (const c of ["", "en", "ar", "ly", "ton"]) made.push(a + b + c);
  // Real brand words spread through the list: some common, some mid, some rare.
  const out = [...made];
  brand.forEach((w, n) => out.splice(n * 90, 0, w));
  return out; // ~2,020 words
}

const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1];
const p50 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const QUERIES = [
  "candle", // common: matches most passages
  "wick supplier lead time",
  "winter collection launch price",
  "oakland stockist",
  "refill customer shipping",
  "kaloen mitorly", // mid-frequency made-up words
  "nothing matches this zzqx", // no match
];

let owner: postgres.Sql;
let brandId: string;
let ownerId: string;
let ctx: Ctx;
let client: Client;

beforeAll(async () => {
  owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
  const [u] = await db.insert(schema.users).values({ email: `speed-${randomUUID()}@test.dev` }).returning();
  ownerId = u.id;
  brandId = (await createBrand(ownerId, { name: "Speed Co" })).id;
  ctx = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });

  // Built in SQL: 10,000 items in seconds. setseed makes the text the same on every run.
  const vocab = vocabulary();
  await owner.begin(async (tx) => {
    await tx`select setseed(0.42)`;
    const n = vocab.length;
    await tx`
      insert into knowledge_items (brand_id, title, visibility, created_by)
      select ${brandId},
             'Note ' || g || ': ' || v.a[1 + floor(power(random(), 3) * ${n})::int] || ' ' || v.a[1 + floor(power(random(), 3) * ${n})::int],
             (array['brand','brand','brand','restricted','shareable'])[1 + floor(random() * 5)::int]::visibility,
             ${ownerId}
      from (select ${vocab}::text[] a) v, generate_series(1, ${ITEMS}) g`;
    await tx`
      insert into knowledge_chunks (brand_id, item_id, version, ordinal, title, text)
      select i.brand_id, i.id, 1, o, i.title,
             array_to_string(array(
               select v.a[1 + floor(power(random(), 3) * ${n})::int]
               from generate_series(1, ${WORDS_PER_CHUNK}) w where o >= 0 and i.id is not null
             ), ' ')
      from (select ${vocab}::text[] a) v, knowledge_items i, generate_series(0, ${CHUNKS_PER_ITEM - 1}) o
      where i.brand_id = ${brandId}`;
    await tx`analyze knowledge_chunks`;
    await tx`analyze knowledge_items`;
  });

  const server = createMcpServer({ userId: ownerId, clientId: "av_speed", clientName: "Speed test", scopes: ["brand:read"] });
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "speed", version: "1.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
}, 120_000);

afterAll(async () => {
  await client?.close();
  // Leave nothing behind: deleting the brand removes its items, passages, actions and members (all cascade).
  if (brandId) await owner`delete from brands where id = ${brandId}`;
  if (ownerId) await owner`delete from users where id = ${ownerId}`;
  await owner?.end();
  await sql.end();
});

async function time(fn: () => Promise<unknown>, rounds = 5) {
  await fn(); // warm-up: first call pays for connections and plan caching
  const ms: number[] = [];
  for (let r = 0; r < rounds; r++) {
    const t = performance.now();
    await fn();
    ms.push(performance.now() - t);
  }
  return ms;
}

const report: Record<string, { p50: number; p95: number }> = {};
const perQuery: string[] = [];

describe(`knowledge search with ${ITEMS.toLocaleString("en-US")} items`, () => {
  it("has the data in place", async () => {
    const [{ n }] = await owner`select count(*)::int n from knowledge_chunks where brand_id = ${brandId}`;
    expect(n).toBe(ITEMS * CHUNKS_PER_ITEM);
    const hits = await withBrand({ brandId, userId: ownerId }, (tx) => searchItems(tx, ctx, "candle"));
    expect(hits.length).toBe(10);
  });

  it(`answers the database query in under ${BUDGET.query} ms (p95)`, async () => {
    const all: number[] = [];
    for (const q of QUERIES) {
      const ms = await time(() => withBrand({ brandId, userId: ownerId }, (tx) => searchItems(tx, ctx, q)));
      const [{ n }] = await owner`select count(*)::int n from knowledge_chunks where brand_id = ${brandId} and tsv @@ to_tsquery('english', ${toTsQuery(q)!})`;
      perQuery.push(`  ${q.padEnd(32)} ${String(n).padStart(6)} matching passages   p50 ${p50(ms).toFixed(1).padStart(6)} ms`);
      all.push(...ms);
    }
    report.query = { p50: p50(all), p95: p95(all) };
    expect(report.query.p95).toBeLessThan(BUDGET.query);
  });

  it(`answers the search_knowledge tool in under ${BUDGET.tool} ms (p95)`, async () => {
    const all: number[] = [];
    for (const q of QUERIES) {
      all.push(
        ...(await time(async () => {
          const out = await runner.run("search_knowledge", { query: q }, ctx, { idempotencyKey: randomUUID() });
          if (out.status !== "done") throw new Error(JSON.stringify(out));
        })),
      );
    }
    report.tool = { p50: p50(all), p95: p95(all) };
    expect(report.tool.p95).toBeLessThan(BUDGET.tool);
  });

  it(`answers a full MCP call in under ${BUDGET.mcp} ms (p95)`, async () => {
    const all: number[] = [];
    for (const q of QUERIES) {
      all.push(
        ...(await time(async () => {
          const res = await client.callTool({ name: "search_knowledge", arguments: { brandId, query: q } });
          if (res.isError) throw new Error(JSON.stringify(res.content));
        })),
      );
    }
    report.mcp = { p50: p50(all), p95: p95(all) };
    expect(report.mcp.p95).toBeLessThan(BUDGET.mcp);
  });

  it("uses the search index: a search with no match is near-instant, however much the brand holds", async () => {
    // Without the index (as under plain row-level security) this reads every passage: ~20 ms at this size.
    const ms = await time(() => withBrand({ brandId, userId: ownerId }, (tx) => searchItems(tx, ctx, "zzqx qqzv")), 9);
    expect(p50(ms)).toBeLessThan(8);
  });

  it("prints the numbers", () => {
    const row = (k: string) => `${k.padEnd(6)} p50 ${report[k]?.p50.toFixed(1).padStart(6)} ms   p95 ${report[k]?.p95.toFixed(1).padStart(6)} ms`;
    console.log(`\nKnowledge search, ${ITEMS} items / ${ITEMS * CHUNKS_PER_ITEM} passages:\n${["query", "tool", "mcp"].map(row).join("\n")}\nDatabase query, per search:\n${perQuery.join("\n")}\n`);
    expect(Object.keys(report)).toHaveLength(3);
  });
});
