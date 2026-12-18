import "server-only";
import { and, desc, eq, ilike, isNull } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { roleCan } from "@/lib/identity";
import { SNAPSHOT_PREFIX } from "./template";

/** Earlier market snapshots in the brand's knowledge (current ones only), for Claude to update instead of repeat. */
export async function existingSnapshots(tx: Tx, ctx: Pick<Ctx, "brandId" | "role">) {
  const K = schema.knowledgeItems;
  const rows = await tx
    .select({ itemId: K.id, title: K.title, updatedAt: K.updatedAt, checkBy: K.checkBy })
    .from(K)
    .where(and(eq(K.brandId, ctx.brandId), ilike(K.title, `${SNAPSHOT_PREFIX}%`), isNull(K.replacedBy), roleCan(ctx.role, "view_restricted") ? undefined : eq(K.visibility, "brand")))
    .orderBy(desc(K.updatedAt))
    .limit(10);
  return rows.map((r) => ({ itemId: r.itemId, title: r.title, updated: r.updatedAt.toISOString().slice(0, 10), checkBy: r.checkBy }));
}
