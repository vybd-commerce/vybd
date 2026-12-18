import "server-only";
import { inArray } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { withBrand } from "@/lib/core";
import { listPlans, PLAN_KEEP_DAYS, priceFloor } from "@/lib/pricing";

/** The Prices page: the person's own price plans (private until shared) and the ones teammates shared. */

async function names(tx: Tx, ids: string[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map<string, string>();
  const rows = await tx.select({ id: schema.users.id, name: schema.users.name, email: schema.users.email }).from(schema.users).where(inArray(schema.users.id, unique));
  return new Map(rows.map((r) => [r.id, r.name || r.email || "A teammate"]));
}

export async function pricesView(ctx: Ctx) {
  return withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, async (tx) => {
    const { plans } = await listPlans(tx, ctx, { limit: 100 });
    const by = await names(tx, plans.filter((p) => !p.mine).map((p) => p.userId));
    const cards = plans.map((p) => ({ ...p, by: p.mine ? null : (by.get(p.userId) ?? "A teammate") }));
    return { mine: cards.filter((p) => p.mine), shared: cards.filter((p) => !p.mine), floor: await priceFloor(tx, ctx.brandId), keepDays: PLAN_KEEP_DAYS };
  });
}

export type PricesView = Awaited<ReturnType<typeof pricesView>>;
