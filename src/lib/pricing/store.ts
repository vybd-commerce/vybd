import "server-only";
import { and, count, desc, eq, isNotNull, or, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { InvalidStateError, NotFoundError } from "@/lib/core";
import { roleCan } from "@/lib/identity";
import { listBeliefs } from "@/lib/policy";
import { checkPrices, PLAN_KEEP_DAYS, type CostInputs } from "./maths";

/**
 * Price plans and the product facts pricing reads. Costs on products are restricted (owner and admins), so they're
 * read only for those roles; everyone else's Claude brings its own numbers. Row-level security (migration 0028)
 * keeps plans private until shared and stops a plan on restricted costs from ever being shared.
 */

type Me = Pick<Ctx, "brandId" | "principalId" | "role">;
export type PlanRow = typeof schema.pricePlans.$inferSelect;

/** The brand's price floor in dollars, if it has one. */
export async function priceFloor(tx: Tx, brandId: string): Promise<number | null> {
  const floors = (await listBeliefs(tx, brandId)).flatMap((b) => (b.kind === "rule" && b.check?.type === "price_floor" ? [b.check.minCents] : []));
  return floors.length ? Math.max(...floors) / 100 : null;
}

/** Active products with their prices, and costs only for roles that may see them. */
export async function pricingProducts(tx: Tx, ctx: Me) {
  const seesCost = roleCan(ctx.role, "view_restricted");
  const rows = await tx
    .select({ id: schema.productVariants.id, product: schema.products.title, variant: schema.productVariants.title, price: schema.productVariants.price, cost: schema.productVariants.cost })
    .from(schema.productVariants)
    .innerJoin(schema.products, eq(schema.products.id, schema.productVariants.productId))
    .where(and(eq(schema.productVariants.brandId, ctx.brandId), eq(schema.products.status, "active")))
    .orderBy(schema.products.title, schema.productVariants.position)
    .limit(40);
  return rows.map((r) => ({
    variantId: r.id,
    name: r.variant && r.variant !== "Default" ? `${r.product}, ${r.variant}` : r.product,
    price: Number(r.price),
    ...(seesCost && r.cost != null ? { cost: Number(r.cost) } : {}),
  }));
}

export interface PlanInput extends Partial<CostInputs> {
  variantId?: string;
  prices?: number[];
}

/**
 * The prices and costs to work with: what the caller gave, filled in from the product when a variantId is given
 * (its price always; its stored cost only for owners and admins). Says when restricted costs were used.
 */
export async function resolveInputs(tx: Tx, ctx: Me, input: PlanInput) {
  let prices = input.prices ?? [];
  let unitCost = input.unitCost;
  let usesBrandCosts = false;
  let product: string | null = null;
  if (input.variantId) {
    const [v] = await tx
      .select({ price: schema.productVariants.price, cost: schema.productVariants.cost, product: schema.products.title, variant: schema.productVariants.title })
      .from(schema.productVariants)
      .innerJoin(schema.products, eq(schema.products.id, schema.productVariants.productId))
      .where(and(eq(schema.productVariants.brandId, ctx.brandId), eq(schema.productVariants.id, input.variantId)));
    if (!v) throw new NotFoundError("No product variant with that id");
    product = v.variant && v.variant !== "Default" ? `${v.product}, ${v.variant}` : v.product;
    if (!prices.length) prices = [Number(v.price)];
    if (unitCost == null && v.cost != null && roleCan(ctx.role, "view_restricted")) {
      unitCost = Number(v.cost);
      usesBrandCosts = true;
    }
  }
  if (!prices.length) throw new InvalidStateError("Give the prices to check, or a variantId to use its price");
  if (unitCost == null) {
    throw new InvalidStateError(
      roleCan(ctx.role, "view_restricted") ? "Give unitCost: this product has no cost saved" : "Give unitCost: product costs are visible to the owner and admins only",
    );
  }
  const costs: CostInputs = {
    unitCost,
    orderUnits: input.orderUnits ?? null,
    freightPerOrder: input.freightPerOrder ?? null,
    dutyPct: input.dutyPct ?? null,
    perSaleCost: input.perSaleCost ?? null,
    feePct: input.feePct ?? null,
    feeFixed: input.feeFixed ?? null,
    adCostPerSale: input.adCostPerSale ?? null,
  };
  return { prices, costs, usesBrandCosts, product };
}

async function myPlan(tx: Tx, ctx: Me, id: string) {
  const [p] = await tx.select().from(schema.pricePlans).where(and(eq(schema.pricePlans.id, id), eq(schema.pricePlans.brandId, ctx.brandId), eq(schema.pricePlans.userId, ctx.principalId)));
  if (!p) throw new NotFoundError("No price plan of yours with that id");
  return p;
}

/** Saves a new plan, or new numbers for one of the caller's own. Returns its id and the maths. */
export async function savePlan(tx: Tx, ctx: Me & Pick<Ctx, "actor">, input: PlanInput & { planId?: string; name: string; note?: string | null }) {
  const { prices, costs, usesBrandCosts } = await resolveInputs(tx, ctx, input);
  const values = {
    name: input.name.trim(),
    variantId: input.variantId ?? null,
    prices,
    costs: costs as unknown as Record<string, number | null>,
    usesBrandCosts,
    note: input.note?.trim() || null,
  };
  let id: string;
  if (input.planId) {
    const was = await myPlan(tx, ctx, input.planId);
    if (usesBrandCosts && was.sharedAt) throw new InvalidStateError("This plan is shared, so it can't use the brand's private costs; give unitCost instead");
    await tx.update(schema.pricePlans).set({ ...values, updatedAt: new Date() }).where(eq(schema.pricePlans.id, input.planId));
    id = input.planId;
  } else {
    const savedBy = ctx.actor.kind === "person" ? ("person" as const) : ("agent" as const);
    [{ id }] = await tx.insert(schema.pricePlans).values({ brandId: ctx.brandId, userId: ctx.principalId, savedBy, ...values }).returning({ id: schema.pricePlans.id });
  }
  return { planId: id, ...checkPrices(prices, costs, await priceFloor(tx, ctx.brandId)) };
}

/** The caller's plans and the team's shared ones, newest first, each worked out against today's price floor. */
export async function listPlans(tx: Tx, ctx: Me, opts: { limit?: number; offset?: number } = {}) {
  const where = and(eq(schema.pricePlans.brandId, ctx.brandId), or(eq(schema.pricePlans.userId, ctx.principalId), isNotNull(schema.pricePlans.sharedAt)));
  const [{ total }] = await tx.select({ total: count() }).from(schema.pricePlans).where(where);
  const rows = await tx
    .select()
    .from(schema.pricePlans)
    .where(where)
    .orderBy(desc(schema.pricePlans.updatedAt))
    .limit(opts.limit ?? 50)
    .offset(opts.offset ?? 0);
  const floor = await priceFloor(tx, ctx.brandId);
  return {
    total,
    plans: rows.map((p) => ({ ...p, mine: p.userId === ctx.principalId, check: checkPrices(p.prices, p.costs as unknown as CostInputs, floor) })),
  };
}

export async function sharePlan(tx: Tx, ctx: Me, id: string, shared: boolean) {
  const p = await myPlan(tx, ctx, id);
  if (shared && p.usesBrandCosts) throw new InvalidStateError("This plan uses the brand's private product costs, so it stays private");
  if (Boolean(p.sharedAt) === shared) return { shared, changed: false };
  await tx.update(schema.pricePlans).set({ sharedAt: shared ? new Date() : null }).where(eq(schema.pricePlans.id, id));
  return { shared, changed: true };
}

export async function deletePlan(tx: Tx, ctx: Me, id: string) {
  await myPlan(tx, ctx, id);
  await tx.delete(schema.pricePlans).where(eq(schema.pricePlans.id, id));
  return { deleted: true };
}

/** The worker's clean-up (see sweep_price_plans in migration 0028). */
export async function sweepPricePlans(at: Date = new Date()) {
  const rows = await db.execute<{ brand_id: string; removed: number }>(sql`select * from sweep_price_plans(${at.toISOString()}::timestamp, ${PLAN_KEEP_DAYS})`);
  return rows.map((r) => ({ brandId: r.brand_id, removed: Number(r.removed) }));
}
