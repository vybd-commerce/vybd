import "server-only";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { ForbiddenError, InvalidStateError, NotFoundError } from "@/lib/core";

/**
 * Lanes: the brand's work split into areas (positioning, research, product, sourcing) that one teammate owns at a
 * time, so everyone can see who's on what. Tasks join a lane with their laneKey and stay private to the people on
 * them; the team sees only each lane's open and done counts (lane_task_counts(), migration 0036). Row-level
 * security lets a member claim only an unowned lane, for themselves, and free only their own unless they're an
 * owner or admin.
 */

export interface LaneRow {
  id: string;
  key: string;
  title: string;
  owner: { id: string; name: string } | null;
  you: boolean;
  open: number;
  done: number;
}

const l = schema.lanes;
const ownerName = sql<string | null>`coalesce(${schema.users.name}, ${schema.users.email})`;

export async function listLanes(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId">): Promise<LaneRow[]> {
  const rows = await tx
    .select({ id: l.id, key: l.key, title: l.title, ownerId: l.ownerId, ownerName })
    .from(l)
    .leftJoin(schema.users, eq(schema.users.id, l.ownerId))
    .where(eq(l.brandId, ctx.brandId))
    .orderBy(asc(l.position), asc(l.createdAt));
  const counts = await tx.execute<{ lane_id: string; open: number; done: number }>(sql`select lane_id, open, done from lane_task_counts()`);
  const byLane = new Map(counts.map((c) => [c.lane_id, c]));
  return rows.map((r) => ({
    id: r.id,
    key: r.key,
    title: r.title,
    owner: r.ownerId ? { id: r.ownerId, name: r.ownerName ?? "Someone who left" } : null,
    you: r.ownerId === ctx.principalId,
    open: byLane.get(r.id)?.open ?? 0,
    done: byLane.get(r.id)?.done ?? 0,
  }));
}

/** The lane with this key in the caller's brand. */
export async function laneByKey(tx: Tx, ctx: Pick<Ctx, "brandId">, key: string) {
  const [lane] = await tx.select().from(l).where(and(eq(l.brandId, ctx.brandId), eq(l.key, key.trim().toLowerCase())));
  if (!lane) {
    const keys = (await tx.select({ key: l.key }).from(l).where(eq(l.brandId, ctx.brandId)).orderBy(asc(l.position))).map((x) => x.key);
    throw new NotFoundError(`There's no "${key}" lane. Lanes here: ${keys.join(", ") || "none"}.`);
  }
  return lane;
}

async function nameOf(tx: Tx, userId: string) {
  const [u] = await tx.select({ name: sql<string>`coalesce(${schema.users.name}, ${schema.users.email}, 'Someone')` }).from(schema.users).where(eq(schema.users.id, userId));
  return u?.name ?? "Someone who left";
}

/** Take an unowned lane. The update matches only while nobody owns it, so of two racing claims exactly one wins. */
export async function claimLane(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId">, key: string) {
  const lane = await laneByKey(tx, ctx, key);
  if (lane.ownerId === ctx.principalId) return { key: lane.key, title: lane.title, owner: "you", changed: false };
  const [claimed] = await tx
    .update(l)
    .set({ ownerId: ctx.principalId })
    .where(and(eq(l.id, lane.id), isNull(l.ownerId)))
    .returning({ id: l.id });
  if (!claimed) {
    const [now] = await tx.select({ ownerId: l.ownerId }).from(l).where(eq(l.id, lane.id));
    const who = now?.ownerId ? await nameOf(tx, now.ownerId) : "Someone";
    throw new InvalidStateError(`${who} owns the ${lane.title} lane. Ask them to release it, or the brand owner to free it.`);
  }
  return { key: lane.key, title: lane.title, owner: "you", changed: true };
}

/** Give a lane back. Its owner can, and so can the brand's owner or an admin. */
export async function releaseLane(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId" | "role">, key: string) {
  const lane = await laneByKey(tx, ctx, key);
  if (!lane.ownerId) return { key: lane.key, title: lane.title, owner: null, changed: false };
  if (lane.ownerId !== ctx.principalId && ctx.role !== "owner" && ctx.role !== "admin") {
    throw new ForbiddenError(`Only ${await nameOf(tx, lane.ownerId)}, or the brand's owner or an admin, can release the ${lane.title} lane.`);
  }
  // Clear only the owner checked: if the lane changed hands meanwhile, nothing is updated.
  const [released] = await tx
    .update(l)
    .set({ ownerId: null })
    .where(and(eq(l.id, lane.id), eq(l.ownerId, lane.ownerId)))
    .returning({ id: l.id });
  if (!released) throw new InvalidStateError("This lane changed hands just now. Read the lanes again.");
  return { key: lane.key, title: lane.title, owner: null, changed: true };
}
