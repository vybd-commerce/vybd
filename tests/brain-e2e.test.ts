import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import { brain, syncBrain } from "@/lib/brain";
import type { Ctx, ToolOutcome } from "@/lib/contracts";
import { personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { runner } from "@/lib/system";

/**
 * The app against a real vybd-brain, end to end. Opt-in, needs the brain running locally with fake providers:
 *   (vybd-brain) MEMORY_SECRET=s LLM_PROVIDER=fake EMBED_PROVIDER=fake uv run uvicorn server.main:app --port 8000
 *   (here)       BRAIN_E2E=1 BRAIN_URL=http://localhost:8000 BRAIN_MEMORY_SECRET=s pnpm vitest run tests/brain-e2e.test.ts
 */
const on = Boolean(process.env.BRAIN_E2E);
const run = (tool: string, input: unknown, ctx: Ctx) => runner.run(tool, input, ctx, { idempotencyKey: randomUUID() });
const done = <T = Record<string, unknown>>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};

let brandId: string;
let businessId: string;
let owner: Ctx;

beforeAll(async () => {
  if (!on) return;
  const [u] = await db.insert(schema.users).values({ email: `brain-e2e-${randomUUID()}@test.dev` }).returning();
  brandId = (await createBrand(u.id, { name: "E2E Candles" })).id;
  owner = personCtx({ brandId, userId: u.id, role: "owner", surface: "web" });
  businessId = await withBrand({ brandId, userId: u.id }, async (tx) => (await tx.select().from(schema.brands).where(eq(schema.brands.id, brandId)))[0].businessId);
});

afterAll(async () => {
  await sql.end();
});

describe.skipIf(!on)("app ⇄ vybd-brain", () => {
  it("backfills every record kind, the brain accepts all of them, and search finds them with sources", async () => {
    done(await run("update_brief", { fields: { oneLiner: "Soy candles for small flats", competitors: ["Boy Smells", "Diptyque"], price: "$38" } }, owner));
    done(await run("add_belief", { kind: "rule", text: "Never discount more than 20%" }, owner));
    done(await run("add_belief", { kind: "voice", text: "Warm and plain" }, owner));
    const itemId = done<{ added: { itemId: string }[] }>(
      await run("add_knowledge", { items: [{ title: "Wholesale terms", text: "Wholesale is 50% of retail, net 30.\n\nMinimum order is 24 units." }] }, owner),
    ).added[0].itemId;
    done(await run("create_product", { title: "Oak candle", options: ["Size"], variants: [{ options: ["8 oz"], price: "38" }, { options: ["12 oz"], price: "52.5" }] }, owner));

    const first = await syncBrain({ scope: [businessId] });
    expect(first).toMatchObject({ rejected: 0, failed: 0 });
    expect(first.applied).toBeGreaterThanOrEqual(5);
    expect(await syncBrain({ scope: [businessId] })).toMatchObject({ sent: 0 });

    const client = brain()!;
    const hits = (await client.search({ business: businessId, query: "Oak candle — 12 oz: 52.50 USD", k: 50 })).results;
    expect(hits.map((h) => h.text)).toEqual(expect.arrayContaining(["Oak candle — 12 oz: 52.50 USD", "Never discount more than 20%", "One-liner: Soy candles for small flats"]));
    expect(hits.find((h) => h.text.startsWith("Wholesale"))?.source).toEqual({ kind: "record", type: "knowledge", id: itemId, version: 1, title: "Wholesale terms" });

    done(await run("delete_knowledge_item", { itemId }, owner));
    expect(await syncBrain({ scope: [businessId] })).toMatchObject({ applied: 1, rejected: 0 });
    const after = (await client.search({ business: businessId, brand: brandId, query: "wholesale", k: 50 })).results;
    expect(after.some((h) => h.text.startsWith("Wholesale"))).toBe(false);

    const ask = await client.ask({ business: businessId, question: "What is the price of the 12 oz oak candle?" });
    expect(ask.sources.length).toBeGreaterThan(0);
  });
});
