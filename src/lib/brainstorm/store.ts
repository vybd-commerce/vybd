import "server-only";
import { and, asc, count, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { InvalidStateError, NotFoundError } from "@/lib/core";
import { listBeliefs } from "@/lib/policy";
import { checkIdeas, IDEA_KEEP_DAYS, MAX_IDEAS_PER_BRAINSTORM, normalize, totalOf, type IdeaKind, type IdeaRules, type NewIdea } from "./checks";

/**
 * Brainstorms and their ideas. Row-level security (migration 0026) shows a brainstorm only to its author until they
 * share it, and lets only the author change it, so every function here runs as the caller.
 */

type Me = Pick<Ctx, "brandId" | "principalId">;
type Saver = Me & Pick<Ctx, "actor">;
export type IdeaRow = typeof schema.ideas.$inferSelect;
export type BrainstormRow = typeof schema.brainstorms.$inferSelect;

/** The hard rules ideas are checked against, and the rivals' names. */
export async function ideaRules(tx: Tx, brandId: string): Promise<IdeaRules> {
  const rules = (await listBeliefs(tx, brandId)).filter((b) => b.kind === "rule" && b.check);
  const floors = rules.flatMap((r) => (r.check?.type === "price_floor" ? [r.check.minCents] : []));
  const rivals = await tx.select({ name: schema.competitors.name }).from(schema.competitors).where(eq(schema.competitors.brandId, brandId));
  return {
    minCents: floors.length ? Math.max(...floors) : null,
    bannedSuppliers: rules.flatMap((r) => (r.check?.type === "banned_supplier" ? r.check.names : [])),
    competitorNames: rivals.map((r) => r.name),
  };
}

/** Ideas of this kind the caller can see (their own and shared ones), newest first, for repeat checks. */
async function takenOf(tx: Tx, brandId: string, kind: IdeaKind, limit = 500) {
  return tx
    .select({ id: schema.ideas.id, text: schema.ideas.text, shortlisted: schema.ideas.shortlisted, userId: schema.ideas.userId })
    .from(schema.ideas)
    .innerJoin(schema.brainstorms, eq(schema.brainstorms.id, schema.ideas.brainstormId))
    .where(and(eq(schema.ideas.brandId, brandId), eq(schema.brainstorms.kind, kind)))
    .orderBy(desc(schema.ideas.createdAt))
    .limit(limit);
}

/** What start_brainstorm gives Claude: texts already thought of (up to 60) and the caller's own shortlist. */
export async function brainstormContext(tx: Tx, ctx: Me, kind: IdeaKind) {
  const rows = await takenOf(tx, ctx.brandId, kind);
  return {
    taken: rows.slice(0, 60).map((r) => r.text),
    shortlist: rows.filter((r) => r.shortlisted && r.userId === ctx.principalId).map((r) => ({ id: r.id, text: r.text })),
  };
}

async function myBrainstorm(tx: Tx, ctx: Me, id: string) {
  const [b] = await tx
    .select()
    .from(schema.brainstorms)
    .where(and(eq(schema.brainstorms.id, id), eq(schema.brainstorms.brandId, ctx.brandId), eq(schema.brainstorms.userId, ctx.principalId)));
  if (!b) throw new NotFoundError("No brainstorm of yours with that id");
  return b;
}

/**
 * Saves a round of ideas to one of the caller's brainstorms (a new one without brainstormId). Ideas that break a
 * hard rule are dropped, with why; repeats of an idea already saved or shared are skipped.
 */
export async function saveIdeas(tx: Tx, ctx: Saver, input: { brainstormId?: string; kind: IdeaKind; topic: string; ideas: NewIdea[] }) {
  let brainstorm: BrainstormRow;
  if (input.brainstormId) {
    brainstorm = await myBrainstorm(tx, ctx, input.brainstormId);
    if (brainstorm.kind !== input.kind) throw new InvalidStateError(`That brainstorm is for ${brainstorm.kind} ideas`);
  } else {
    [brainstorm] = await tx.insert(schema.brainstorms).values({ brandId: ctx.brandId, userId: ctx.principalId, kind: input.kind, topic: input.topic.trim() }).returning();
  }

  const taken = new Set((await takenOf(tx, ctx.brandId, input.kind, 5000)).map((r) => normalize(r.text)));
  const verdicts = checkIdeas(input.kind, input.ideas, await ideaRules(tx, ctx.brandId), taken);
  const keep = input.ideas.flatMap((idea, n) => {
    const v = verdicts[n];
    return v.outcome === "keep" ? [{ idea, v }] : [];
  });

  const [{ n: already }] = await tx.select({ n: count() }).from(schema.ideas).where(eq(schema.ideas.brainstormId, brainstorm.id));
  if (already + keep.length > MAX_IDEAS_PER_BRAINSTORM) {
    throw new InvalidStateError(`A brainstorm holds at most ${MAX_IDEAS_PER_BRAINSTORM} ideas; start a new one (leave out brainstormId)`);
  }

  const rows = keep.length
    ? await tx
        .insert(schema.ideas)
        .values(
          keep.map(({ idea, v }) => ({
            brandId: ctx.brandId,
            brainstormId: brainstorm.id,
            userId: ctx.principalId,
            text: idea.text.trim(),
            why: idea.why?.trim() || null,
            priceCents: v.priceCents,
            scores: v.scores,
            flags: v.flags,
            savedBy: ctx.actor.kind === "person" ? ("person" as const) : ("agent" as const),
          })),
        )
        .returning()
    : [];
  await tx.update(schema.brainstorms).set({ updatedAt: new Date() }).where(eq(schema.brainstorms.id, brainstorm.id));

  return {
    brainstormId: brainstorm.id,
    saved: rows.map((r) => ({ id: r.id, text: r.text, flags: r.flags })),
    dropped: input.ideas.flatMap((idea, n) => {
      const v = verdicts[n];
      return v.outcome === "drop" ? [{ text: idea.text, reason: v.reason }] : [];
    }),
    repeats: verdicts.filter((v) => v.outcome === "repeat").length,
  };
}

/** Marks the caller's own ideas as shortlisted, or not. */
export async function shortlistIdeas(tx: Tx, ctx: Me, ideaIds: string[], on: boolean) {
  const mine = and(eq(schema.ideas.brandId, ctx.brandId), eq(schema.ideas.userId, ctx.principalId), inArray(schema.ideas.id, ideaIds));
  const found = await tx.select({ id: schema.ideas.id }).from(schema.ideas).where(mine);
  if (found.length !== new Set(ideaIds).size) throw new NotFoundError("Some of those ideas aren't yours or don't exist");
  await tx.update(schema.ideas).set({ shortlisted: on }).where(mine);
  return { changed: found.length };
}

/** Shares a brainstorm with the team, or makes it private again. Only its author, on the web. */
export async function shareBrainstorm(tx: Tx, ctx: Me, id: string, shared: boolean) {
  const b = await myBrainstorm(tx, ctx, id);
  if (Boolean(b.sharedAt) === shared) return { shared, changed: false };
  await tx.update(schema.brainstorms).set({ sharedAt: shared ? new Date() : null }).where(eq(schema.brainstorms.id, id));
  return { shared, changed: true };
}

export async function deleteBrainstorm(tx: Tx, ctx: Me, id: string) {
  const b = await myBrainstorm(tx, ctx, id);
  await tx.delete(schema.brainstorms).where(eq(schema.brainstorms.id, b.id));
  return { deleted: true };
}

export interface BrainstormView extends BrainstormRow {
  mine: boolean;
  ideas: (IdeaRow & { total: number | null })[];
}

/** The caller's brainstorms and the ones teammates shared, newest first, ideas best-scored first. */
export async function listBrainstorms(tx: Tx, ctx: Me): Promise<BrainstormView[]> {
  const sessions = await tx
    .select()
    .from(schema.brainstorms)
    .where(and(eq(schema.brainstorms.brandId, ctx.brandId), or(eq(schema.brainstorms.userId, ctx.principalId), isNotNull(schema.brainstorms.sharedAt))))
    .orderBy(desc(schema.brainstorms.updatedAt))
    .limit(100);
  if (!sessions.length) return [];
  const rows = await tx
    .select()
    .from(schema.ideas)
    .where(inArray(schema.ideas.brainstormId, sessions.map((s) => s.id)))
    .orderBy(asc(schema.ideas.createdAt));
  const by = Map.groupBy(rows, (r) => r.brainstormId);
  return sessions.map((s) => ({
    ...s,
    mine: s.userId === ctx.principalId,
    ideas: (by.get(s.id) ?? [])
      .map((i) => ({ ...i, total: totalOf(i.scores ?? null) }))
      .sort((a, b) => Number(b.shortlisted) - Number(a.shortlisted) || (b.total ?? -1) - (a.total ?? -1)),
  }));
}

/** The worker's clean-up (see sweep_ideas in migration 0026). */
export async function sweepIdeas(at: Date = new Date()) {
  const rows = await db.execute<{ brand_id: string; removed: number }>(sql`select * from sweep_ideas(${at.toISOString()}::timestamp, ${IDEA_KEEP_DAYS})`);
  return rows.map((r) => ({ brandId: r.brand_id, removed: Number(r.removed) }));
}
