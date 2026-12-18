import "server-only";
import { z } from "zod";
import { appTool } from "@/lib/core";
import { checkPrices, deletePlan, listPlans, priceFloor, PRICING_METHOD, pricingProducts, resolveInputs, savePlan, sharePlan } from "@/lib/pricing";

/**
 * M4 pricing tools: unit economics in plain arithmetic on our server. price_check gives Claude the method and the
 * products (no numbers) or works out the numbers; save_price_plan keeps a plan privately; list_price_plans reads them
 * back. Product costs are restricted, so only an owner's or admin's call reads them. Share and delete are web-only.
 */

const amount = z.number().min(0).max(1_000_000);
const costs = {
  variantId: z.uuid().optional().describe("Use this product's price (and its saved cost, owner and admins only)"),
  unitCost: amount.optional().describe("To make or buy one unit"),
  orderUnits: z.number().int().min(1).max(10_000_000).optional().describe("Units in one order (minimum order)"),
  freightPerOrder: amount.optional().describe("Shipping the whole order to you"),
  dutyPct: z.number().min(0).max(100).optional(),
  perSaleCost: amount.optional().describe("Packaging and shipping you pay, per sale"),
  feePct: z.number().min(0).max(50).optional().describe("Payment or marketplace fee, % of price"),
  feeFixed: amount.optional().describe("Fixed fee per sale"),
  adCostPerSale: amount.optional(),
};
const prices = z.array(z.number().positive().max(1_000_000)).min(1).max(5);
const result = z.object({
  price: z.number(),
  costPerSale: z.number(),
  profit: z.number(),
  marginPct: z.number(),
  afterAds: z.number().optional(),
  paybackUnits: z.number().optional(),
  problems: z.array(z.string()),
  flags: z.array(z.string()),
});
const maths = {
  landedCost: z.number(),
  cashForOrder: z.number().optional(),
  priceFor: z.record(z.string(), z.number()).describe("Price for each gross margin"),
  results: z.array(result),
};

export const priceCheck = appTool({
  name: "price_check",
  description: "With no prices or costs: the pricing method, products and price floor. With them: landed cost, margin, payback and the price for 50-70% margin.",
  input: z.object({ prices: prices.optional(), ...costs }),
  output: z.object({
    method: z.string().optional(),
    floor: z.number().nullable().optional(),
    products: z.array(z.object({ variantId: z.string(), name: z.string(), price: z.number(), cost: z.number().optional() })).optional(),
    landedCost: maths.landedCost.optional(),
    cashForOrder: maths.cashForOrder,
    priceFor: maths.priceFor.optional(),
    results: maths.results.optional(),
    note: z.string().optional(),
  }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async (input, { ctx, db: tx }) => {
    const floor = await priceFloor(tx, ctx.brandId);
    if (!input.prices && input.unitCost == null && !input.variantId) {
      return { method: PRICING_METHOD, floor, products: await pricingProducts(tx, ctx) };
    }
    const r = await resolveInputs(tx, ctx, input);
    return { ...checkPrices(r.prices, r.costs, floor), ...(r.usesBrandCosts ? { note: "Used the product's saved cost (owner and admins only)" } : {}) };
  },
});

export const savePricePlan = appTool({
  name: "save_price_plan",
  description: "Save a price plan to the person's private plans (planId: revise one). Returns the maths.",
  input: z.object({
    planId: z.uuid().optional(),
    name: z.string().trim().min(1).max(200).describe('e.g. "12 oz candle at launch"'),
    prices,
    ...costs,
    note: z.string().trim().max(500).optional().describe("The reasoning, in a line or two"),
  }),
  output: z.object({ planId: z.string(), ...maths }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async (input, { ctx, db: tx }) => savePlan(tx, ctx, input),
});

export const listPricePlans = appTool({
  name: "list_price_plans",
  description: "List the person's price plans and the team's shared ones, with each plan's numbers.",
  input: z.object({ limit: z.number().int().min(1).max(20).optional(), offset: z.number().int().min(0).optional() }),
  output: z.object({
    total: z.number(),
    plans: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        note: z.string().nullable(),
        shared: z.boolean(),
        mine: z.boolean(),
        costs: z.record(z.string(), z.number()),
        results: z.array(z.object({ price: z.number(), profit: z.number(), marginPct: z.number(), problems: z.array(z.string()).optional() })),
      }),
    ),
  }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async ({ limit, offset }, { ctx, db: tx }) => {
    const { total, plans } = await listPlans(tx, ctx, { limit: limit ?? 10, offset });
    return {
      total,
      plans: plans.map((p) => ({
        id: p.id,
        name: p.name,
        note: p.note,
        shared: !!p.sharedAt,
        mine: p.mine,
        costs: Object.fromEntries(Object.entries(p.costs).filter((e): e is [string, number] => e[1] != null)),
        results: p.check.results.map((x) => ({ price: x.price, profit: x.profit, marginPct: x.marginPct, ...(x.problems.length ? { problems: x.problems } : {}) })),
      })),
    };
  },
});

/** Web only, by the author: AI apps never share a person's plans. */
export const sharePricePlan = appTool({
  name: "share_price_plan",
  description: "Share one of your price plans with the team, or make it private again.",
  input: z.object({ planId: z.uuid(), shared: z.boolean() }),
  output: z.object({ shared: z.boolean(), changed: z.boolean() }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  surfaces: ["web"],
  peopleOnly: true,
  handler: async ({ planId, shared }, { ctx, db: tx }) => sharePlan(tx, ctx, planId, shared),
});

export const deletePricePlan = appTool({
  name: "delete_price_plan",
  description: "Delete one of your price plans.",
  input: z.object({ planId: z.uuid() }),
  output: z.object({ deleted: z.boolean() }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  surfaces: ["web"],
  peopleOnly: true,
  handler: async ({ planId }, { ctx, db: tx }) => deletePlan(tx, ctx, planId),
});

export const PRICING_TOOLS = [priceCheck, savePricePlan, listPricePlans, sharePricePlan, deletePricePlan];
