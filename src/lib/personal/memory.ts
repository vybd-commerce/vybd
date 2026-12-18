import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import type { ActorKind, Ctx } from "@/lib/contracts";
import { NotFoundError } from "@/lib/core";
import { toTsQuery } from "@/lib/knowledge";

/**
 * M4: a person's private memory in one brand. Row-level security shows each row only to the person it belongs to
 * (migration 0021), so every query here sees the caller's own notes and nothing else; the user_id filters below
 * repeat that rule for clarity and so the index is used.
 */

export const MEMORY_TEXT_MAX = 20_000;
export const MEMORY_TITLE_MAX = 200;

export interface MemoryNote {
  id: string;
  title: string | null;
  text: string;
  savedBy: ActorKind;
  promotedItemId: string | null;
  promotedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const cols = {
  id: schema.memories.id,
  title: schema.memories.title,
  text: schema.memories.text,
  savedBy: schema.memories.savedBy,
  promotedItemId: schema.memories.promotedItemId,
  promotedAt: schema.memories.promotedAt,
  createdAt: schema.memories.createdAt,
  updatedAt: schema.memories.updatedAt,
};

const mine = (ctx: Pick<Ctx, "brandId" | "principalId">) => and(eq(schema.memories.brandId, ctx.brandId), eq(schema.memories.userId, ctx.principalId));

export async function saveMemory(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId" | "actor">, note: { text: string; title?: string | null }) {
  const [row] = await tx
    .insert(schema.memories)
    .values({
      brandId: ctx.brandId,
      userId: ctx.principalId,
      title: note.title?.trim() || null,
      text: note.text.trim(),
      savedBy: ctx.actor.kind === "person" ? "person" : "agent",
    })
    .returning({ id: schema.memories.id });
  return { memoryId: row.id };
}

export async function getMemory(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId">, id: string): Promise<MemoryNote> {
  const [row] = await tx.select(cols).from(schema.memories).where(and(mine(ctx), eq(schema.memories.id, id)));
  if (!row) throw new NotFoundError("That note isn't in your memory");
  return row;
}

export async function editMemory(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId">, id: string, change: { text?: string; title?: string | null }) {
  await getMemory(tx, ctx, id);
  const set: Partial<typeof schema.memories.$inferInsert> = { updatedAt: new Date() };
  if (change.text !== undefined) set.text = change.text.trim();
  if (change.title !== undefined) set.title = change.title?.trim() || null;
  await tx.update(schema.memories).set(set).where(and(mine(ctx), eq(schema.memories.id, id)));
  return { memoryId: id };
}

export async function forgetMemory(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId">, id: string) {
  const gone = await tx.delete(schema.memories).where(and(mine(ctx), eq(schema.memories.id, id))).returning({ id: schema.memories.id });
  if (!gone.length) throw new NotFoundError("That note isn't in your memory");
  return { memoryId: id };
}

/** Marks a note as shared with the brand, once the item made from it exists. */
export async function markPromoted(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId">, id: string, itemId: string) {
  await tx.update(schema.memories).set({ promotedItemId: itemId, promotedAt: new Date() }).where(and(mine(ctx), eq(schema.memories.id, id)));
}

/**
 * The caller's notes, best match first when there's a query (any of its words; notes with more of them, or with
 * them in the title, rank higher), else newest first.
 */
export async function recallMemory(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId">, opts: { query?: string; limit?: number; offset?: number } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 10, 1), 100);
  const offset = Math.max(opts.offset ?? 0, 0);
  const q = opts.query?.trim() ? toTsQuery(opts.query) : null;
  if (opts.query?.trim() && !q) return { total: 0, notes: [] as (MemoryNote & { score: number | null })[] };
  const match = q ? sql`${schema.memories.tsv} @@ to_tsquery('english', ${q})` : undefined;
  const where = and(mine(ctx), match);
  const score = q ? sql<number>`ts_rank_cd(${schema.memories.tsv}, to_tsquery('english', ${q}))` : sql<number | null>`null::real`;
  const rows = await tx
    .select({ ...cols, score })
    .from(schema.memories)
    .where(where)
    .orderBy(...(q ? [desc(score), desc(schema.memories.updatedAt)] : [desc(schema.memories.updatedAt)]))
    .limit(limit)
    .offset(offset);
  const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(schema.memories).where(where);
  return { total: count.n, notes: rows.map((r) => ({ ...r, score: r.score == null ? null : Number(r.score) })) };
}
