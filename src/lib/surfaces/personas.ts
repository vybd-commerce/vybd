import "server-only";
import { inArray } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { withBrand } from "@/lib/core";
import { listPersonas, PERSONA_KEEP_DAYS } from "@/lib/personas";

/** The Personas page: the person's own personas (private until shared) and the ones teammates shared. */

async function names(tx: Tx, ids: string[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map<string, string>();
  const rows = await tx.select({ id: schema.users.id, name: schema.users.name, email: schema.users.email }).from(schema.users).where(inArray(schema.users.id, unique));
  return new Map(rows.map((r) => [r.id, r.name || r.email || "A teammate"]));
}

export async function personasView(ctx: Ctx) {
  return withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, async (tx) => {
    const { personas } = await listPersonas(tx, ctx, { limit: 100 });
    const by = await names(tx, personas.filter((p) => !p.mine).map((p) => p.userId));
    const cards = personas.map((p) => ({ ...p, by: p.mine ? null : (by.get(p.userId) ?? "A teammate") }));
    return { mine: cards.filter((p) => p.mine), shared: cards.filter((p) => !p.mine), keepDays: PERSONA_KEEP_DAYS };
  });
}

export type PersonasView = Awaited<ReturnType<typeof personasView>>;
