import "server-only";
import { inArray } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { DRAFT_KEEP_DAYS, listDrafts } from "@/lib/copy";
import { withBrand } from "@/lib/core";

/** The Copy page: the person's own drafts (private until shared) and the ones teammates shared, checked against today's rules. */

async function names(tx: Tx, ids: string[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map<string, string>();
  const rows = await tx.select({ id: schema.users.id, name: schema.users.name, email: schema.users.email }).from(schema.users).where(inArray(schema.users.id, unique));
  return new Map(rows.map((r) => [r.id, r.name || r.email || "A teammate"]));
}

export async function copyView(ctx: Ctx) {
  return withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, async (tx) => {
    const { drafts } = await listDrafts(tx, ctx, { limit: 100 });
    const by = await names(tx, drafts.filter((d) => !d.mine).map((d) => d.userId));
    const cards = drafts.map((d) => ({ ...d, by: d.mine ? null : (by.get(d.userId) ?? "A teammate") }));
    return { mine: cards.filter((d) => d.mine), shared: cards.filter((d) => !d.mine), keepDays: DRAFT_KEEP_DAYS };
  });
}

export type CopyView = Awaited<ReturnType<typeof copyView>>;
