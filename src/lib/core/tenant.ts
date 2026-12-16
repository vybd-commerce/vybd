import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import type { Ctx, MemberRole, Surface } from "@/lib/contracts";
import { personCtx } from "./ctx";
import { ForbiddenError } from "./errors";

/** Who is acting and for which brand. P0-4 grows this into the full Ctx. */
export type BrandScope = { brandId: string; userId: string };

async function setContext(tx: Tx, brandId: string | null, userId: string) {
  // is_local = true: the settings end with the transaction, so pooled connections never leak them.
  await tx.execute(sql`select set_config('app.user_id', ${userId}, true), set_config('app.brand_id', ${brandId ?? ""}, true)`);
}

/**
 * Run `fn` in one transaction scoped to a brand. Row-level security then shows and accepts only that brand's rows.
 * Checks the user is a member first; returns their role. This is the only way services touch brand tables.
 */
export async function withBrand<T>(scope: BrandScope, fn: (tx: Tx, role: MemberRole) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await setContext(tx, null, scope.userId);
    const [m] = await tx
      .select({ role: schema.members.role })
      .from(schema.members)
      .where(and(eq(schema.members.brandId, scope.brandId), eq(schema.members.userId, scope.userId)));
    if (!m) throw new ForbiddenError("Not a member of this brand");
    await setContext(tx, scope.brandId, scope.userId);
    return fn(tx, m.role);
  });
}

/** withBrand() plus the person's Ctx, for services called from a surface. */
export async function withPersonCtx<T>(
  scope: BrandScope & { surface: Surface; scopes?: readonly string[] },
  fn: (tx: Tx, ctx: Ctx) => Promise<T>,
): Promise<T> {
  return withBrand(scope, (tx, role) => fn(tx, personCtx({ ...scope, role })));
}

/** A transaction with only the user set: they see their own memberships and those brands, nothing else. */
export async function withUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await setContext(tx, null, userId);
    return fn(tx);
  });
}

/**
 * For creating a brand: scoped to a brand id that has no members yet. Only identity/brands.ts may call this.
 * @internal
 */
export async function withNewBrand<T>(brandId: string, userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await setContext(tx, brandId, userId);
    return fn(tx);
  });
}
