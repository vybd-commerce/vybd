import "server-only";
import { inArray } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import { IDEA_KEEP_DAYS, listBrainstorms } from "@/lib/brainstorm";
import type { Ctx } from "@/lib/contracts";
import { withBrand } from "@/lib/core";

/** The Ideas page: the person's own brainstorms (private until shared) and the ones teammates shared. */

async function names(tx: Tx, ids: string[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map<string, string>();
  const rows = await tx.select({ id: schema.users.id, name: schema.users.name, email: schema.users.email }).from(schema.users).where(inArray(schema.users.id, unique));
  return new Map(rows.map((r) => [r.id, r.name || r.email || "A teammate"]));
}

export async function ideasView(ctx: Ctx) {
  return withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, async (tx) => {
    const all = await listBrainstorms(tx, ctx);
    const by = await names(tx, all.filter((b) => !b.mine).map((b) => b.userId));
    const cards = all.map((b) => ({ ...b, by: b.mine ? null : (by.get(b.userId) ?? "A teammate") }));
    return { mine: cards.filter((b) => b.mine), shared: cards.filter((b) => !b.mine), keepDays: IDEA_KEEP_DAYS };
  });
}

export type IdeasView = Awaited<ReturnType<typeof ideasView>>;
