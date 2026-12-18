import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, ToolOutcome } from "@/lib/contracts";
import { agentCtx, personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { checkPrices } from "@/lib/pricing/maths";
import { sweepPricePlans } from "@/lib/pricing/store";
import { createMcpServer } from "@/lib/surfaces/mcp";
import { pricesView } from "@/lib/surfaces/pricing";
import { runner } from "@/lib/system";

/** M4 pricing: the arithmetic, restricted costs, private plans, clean-up, and the token budget. */

let brandId: string;
let ownerId: string;
let leoId: string;
let variantId: string;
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

/** The worked example below: a $8 candle made 500 at a time. */
const COSTS = { unitCost: 8, orderUnits: 500, freightPerOrder: 600, dutyPct: 5, perSaleCost: 6, feePct: 2.9, feeFixed: 0.3, adCostPerSale: 10 };

beforeAll(async () => {
  ownerId = await user(`p-owner-${tag}@test.dev`, "Maya");
  brandId = (await createBrand(ownerId, { name: "Pricing Co" })).id;
  leoId = await user(`p-leo-${tag}@test.dev`, "Leo");
  await withBrand({ brandId, userId: ownerId }, async (tx) => {
    await tx.insert(schema.members).values({ brandId, userId: leoId, role: "member" });
    await tx.insert(schema.beliefs).values({ brandId, kind: "rule", text: "Never price under $30", check: { type: "price_floor", minCents: 3000 } });
    const [p] = await tx.insert(schema.products).values({ brandId, title: "Soy candle", handle: `soy-${tag}`, createdBy: ownerId }).returning();
    [{ id: variantId }] = await tx.insert(schema.productVariants).values({ brandId, productId: p.id, position: 1, title: "8 oz", price: "36.00", cost: "9.50" }).returning();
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

describe("the arithmetic (no database)", () => {
  it("works out landed cost, margin, ads, the order's cash and payback, and the price for each margin", () => {
    const out = checkPrices([36, 42, 24], COSTS, 30);
    // 8 × 1.05 duty + 600 / 500 freight = 9.60 landed; 500 × 9.60 = 4,800 for one order.
    expect(out).toMatchObject({ landedCost: 9.6, cashForOrder: 4800, priceFor: { "50%": 33.76, "60%": 42.86, "70%": 58.67 } });
    // At $36: 9.60 + 6 + 0.30 + 2.9% of 36 (1.044) = 16.94 per sale; 19.06 profit; 9.06 after $10 ads; 4,800 / 9.056 → 531 sales.
    expect(out.results[0]).toEqual({ price: 36, costPerSale: 16.94, profit: 19.06, marginPct: 52.9, afterAds: 9.06, paybackUnits: 531, problems: [], flags: [] });
    expect(out.results[1]).toMatchObject({ price: 42, profit: 24.88, marginPct: 59.2, paybackUnits: 323, problems: [], flags: [] });
    expect(out.results[2]).toEqual({
      price: 24,
      costPerSale: 16.6,
      profit: 7.4,
      marginPct: 30.9,
      afterAds: -2.6,
      problems: ["Under the brand's $30 price floor"],
      flags: ["30.9% gross margin leaves little for ads, returns and discounts", "Loses $2.60 per sale after ads"],
    });
  });

  it("a price under cost loses money; just the unit cost is enough to start", () => {
    expect(checkPrices([5], { unitCost: 8 }, null).results[0]).toMatchObject({ profit: -3, problems: ["Loses $3 on every sale"] });
    expect(checkPrices([16], { unitCost: 8 }, null)).toMatchObject({ landedCost: 8, priceFor: { "50%": 16 }, results: [{ marginPct: 50 }] });
  });
});

describe("pricing tools", () => {
  it("price_check with nothing gives the method, the floor and products, with costs only for the owner and admins", async () => {
    const member = done<{ method: string; floor: number; products: Record<string, unknown>[] }>(await run("price_check", {}, leoClaude));
    expect(member.method).toMatch(/Don't redo it yourself/);
    expect(member.floor).toBe(30);
    expect(member.products).toEqual([{ variantId, name: "Soy candle, 8 oz", price: 36 }]);
    expect(done<{ products: Record<string, unknown>[] }>(await run("price_check", {}, ownerClaude)).products).toEqual([{ variantId, name: "Soy candle, 8 oz", price: 36, cost: 9.5 }]);
  });

  it("a member's Claude brings its own unit cost; the owner's can use the saved one", async () => {
    expect(await run("price_check", { variantId }, leoClaude)).toMatchObject({ status: "failed", error: expect.stringContaining("owner and admins only") });
    expect(done<{ results: { price: number }[] }>(await run("price_check", { variantId, unitCost: 7 }, leoClaude)).results[0].price).toBe(36);
    const own = done<{ landedCost: number; note: string }>(await run("price_check", { variantId }, ownerClaude));
    expect(own).toMatchObject({ landedCost: 9.5, note: expect.stringContaining("saved cost") });
  });

  it("save_price_plan keeps it privately; nobody else sees it, the owner included", async () => {
    const saved = done<{ planId: string; results: unknown[] }>(await run("save_price_plan", { name: "8 oz at launch", prices: [36, 42], ...COSTS, note: "Supplier quote, March" }, leoClaude));
    expect(saved.results).toHaveLength(2);
    const [row] = await withBrand({ brandId, userId: leoId }, (tx) => tx.select().from(schema.actions).where(eq(schema.actions.tool, "save_price_plan")).limit(1));
    expect(JSON.stringify(row.input)).not.toContain("Supplier quote");

    expect((await pricesView(owner)).shared).toEqual([]);
    expect(done<{ total: number }>(await run("list_price_plans", {}, ownerClaude)).total).toBe(0);
    const mine = done<{ plans: { name: string; costs: Record<string, number>; results: { price: number }[] }[] }>(await run("list_price_plans", {}, leoClaude)).plans;
    expect(mine).toEqual([expect.objectContaining({ name: "8 oz at launch", shared: false, mine: true, costs: COSTS })]);

    // Only Leo, on the web, shares it; then the team reads it.
    expect((await run("share_price_plan", { planId: saved.planId, shared: true }, leoClaude)).status).toBe("denied");
    expect((await run("share_price_plan", { planId: saved.planId, shared: true }, owner)).status).toBe("failed");
    done(await run("share_price_plan", { planId: saved.planId, shared: true }, leo));
    expect((await pricesView(owner)).shared).toEqual([expect.objectContaining({ by: "Leo", name: "8 oz at launch" })]);
    expect((await run("delete_price_plan", { planId: saved.planId }, owner)).status).toBe("failed");
  });

  it("a plan on the brand's private costs can never be shared, not even by changing the row directly", async () => {
    const { planId } = done<{ planId: string }>(await run("save_price_plan", { name: "Owner's view", prices: [36], variantId }, ownerClaude));
    expect((await pricesView(owner)).mine.find((p) => p.id === planId)).toMatchObject({ usesBrandCosts: true });
    expect(await run("share_price_plan", { planId, shared: true }, owner)).toMatchObject({ status: "failed", error: expect.stringContaining("stays private") });
    await expect(withBrand({ brandId, userId: ownerId }, (tx) => tx.update(schema.pricePlans).set({ sharedAt: new Date() }).where(eq(schema.pricePlans.id, planId)))).rejects.toThrow();
  });
});

describe("keeping price plans small", () => {
  it("deletes unshared plans untouched for 60 days; keeps shared and recent ones", async () => {
    const save = async (name: string) => done<{ planId: string }>(await run("save_price_plan", { name: `${name} ${tag}`, prices: [40], unitCost: 9 }, leoClaude)).planId;
    const old = await save("old");
    const oldShared = await save("old shared");
    const recent = await save("recent");
    done(await run("share_price_plan", { planId: oldShared, shared: true }, leo));
    const age = (id: string, days: number) =>
      withBrand({ brandId, userId: leoId }, (tx) => tx.update(schema.pricePlans).set({ updatedAt: new Date(Date.now() - days * 86_400_000) }).where(eq(schema.pricePlans.id, id)));
    await age(old, 61);
    await age(oldShared, 61);
    await age(recent, 59);

    expect((await sweepPricePlans(new Date())).find((s) => s.brandId === brandId)?.removed).toBe(1);
    const left = await withBrand({ brandId, userId: leoId }, (tx) => tx.select({ id: schema.pricePlans.id }).from(schema.pricePlans).where(eq(schema.pricePlans.userId, leoId)));
    expect(left.map((r) => r.id)).toEqual(expect.arrayContaining([oldShared, recent]));
    expect(left.map((r) => r.id)).not.toContain(old);
  });
});

describe("token budget", () => {
  const TOOLS = ["price_check", "save_price_plan", "list_price_plans"];

  it("Claude sees only the three pricing tools, and they stay small", async () => {
    const server = createMcpServer({ userId: leoId, clientId: "av_test", clientName: "Test", scopes: ["brand:read", "brand:write"] });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const all = (await client.listTools()).tools;
    expect(all.map((t) => t.name)).not.toContain("share_price_plan");
    expect(all.map((t) => t.name)).not.toContain("delete_price_plan");
    const tools = all.filter((t) => TOOLS.includes(t.name));
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    const sizes = Object.fromEntries(tools.map((t) => [t.name, JSON.stringify(t).length]));
    expect(Object.values(sizes).reduce((x, y) => x + y, 0), JSON.stringify(sizes)).toBeLessThanOrEqual(5_500);
    for (const t of tools) expect((t.description ?? "").length, t.name).toBeLessThanOrEqual(200);
    await client.close();
  });

  it("price_check's start reply stays small", async () => {
    expect(JSON.stringify(done(await run("price_check", {}, leoClaude))).length).toBeLessThanOrEqual(3_000);
  });
});
