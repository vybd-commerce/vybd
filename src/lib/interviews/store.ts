import "server-only";
import { and, count, desc, eq, isNotNull, or, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { InvalidStateError, NotFoundError } from "@/lib/core";
import { getBrief } from "@/lib/knowledge";
import { contactDetailsIn, INTERVIEW_KEEP_DAYS, tally, type Finding } from "./insights";

/**
 * Customer interviews. Row-level security (migration 0029) shows an interview only to its author until they share it,
 * and lets only the author change it, so every function here runs as the caller.
 */

type Me = Pick<Ctx, "brandId" | "principalId">;
export type InterviewRow = typeof schema.interviews.$inferSelect;

export async function briefFields(tx: Tx, brandId: string) {
  return ((await getBrief(tx, brandId))?.fields ?? {}) as Record<string, unknown>;
}

async function myInterview(tx: Tx, ctx: Me, id: string) {
  const [i] = await tx
    .select()
    .from(schema.interviews)
    .where(and(eq(schema.interviews.id, id), eq(schema.interviews.brandId, ctx.brandId), eq(schema.interviews.userId, ctx.principalId)));
  if (!i) throw new NotFoundError("No interview of yours with that id");
  return i;
}

export interface InterviewInput {
  interviewId?: string;
  who: string;
  heldOn?: string | null;
  notes?: string | null;
  quotes?: string[];
  findings?: Finding[];
}

export async function saveInterview(tx: Tx, ctx: Me & Pick<Ctx, "actor">, input: InterviewInput) {
  const values = {
    who: input.who.trim(),
    heldOn: input.heldOn || null,
    notes: input.notes?.trim() || null,
    quotes: (input.quotes ?? []).map((q) => q.trim()).filter(Boolean),
    findings: (input.findings ?? []).map((f) => ({ ...f, evidence: f.evidence.trim() })),
  };
  const contact = contactDetailsIn([values.who, values.notes ?? "", ...values.quotes, ...values.findings.map((f) => f.evidence)].join("\n"));
  if (contact.length) throw new InvalidStateError(`Leave out ${contact.join(" and ")}: interviews keep what people said, not how to reach them`);
  let id: string;
  if (input.interviewId) {
    await myInterview(tx, ctx, input.interviewId);
    await tx.update(schema.interviews).set({ ...values, updatedAt: new Date() }).where(eq(schema.interviews.id, input.interviewId));
    id = input.interviewId;
  } else {
    const savedBy = ctx.actor.kind === "person" ? ("person" as const) : ("agent" as const);
    [{ id }] = await tx.insert(schema.interviews).values({ brandId: ctx.brandId, userId: ctx.principalId, savedBy, ...values }).returning({ id: schema.interviews.id });
  }
  return { interviewId: id };
}

const visible = (ctx: Me, mineOnly?: boolean) =>
  and(
    eq(schema.interviews.brandId, ctx.brandId),
    mineOnly ? eq(schema.interviews.userId, ctx.principalId) : or(eq(schema.interviews.userId, ctx.principalId), isNotNull(schema.interviews.sharedAt)),
  );

/** The caller's interviews and the team's shared ones, newest first. */
export async function listInterviews(tx: Tx, ctx: Me, opts: { mineOnly?: boolean; limit?: number; offset?: number } = {}) {
  const where = visible(ctx, opts.mineOnly);
  const [{ total }] = await tx.select({ total: count() }).from(schema.interviews).where(where);
  const rows = await tx
    .select()
    .from(schema.interviews)
    .where(where)
    .orderBy(desc(schema.interviews.updatedAt))
    .limit(opts.limit ?? 50)
    .offset(opts.offset ?? 0);
  return { total, interviews: rows.map((i) => ({ ...i, mine: i.userId === ctx.principalId })) };
}

/** What every interview the caller can see says about the brief, worked out now against today's brief. */
export async function insights(tx: Tx, ctx: Me, opts: { mineOnly?: boolean } = {}) {
  const rows = await tx.select({ who: schema.interviews.who, findings: schema.interviews.findings }).from(schema.interviews).where(visible(ctx, opts.mineOnly)).limit(500);
  return tally(rows, await briefFields(tx, ctx.brandId));
}

export async function shareInterview(tx: Tx, ctx: Me, id: string, shared: boolean) {
  const i = await myInterview(tx, ctx, id);
  if (Boolean(i.sharedAt) === shared) return { shared, changed: false };
  await tx.update(schema.interviews).set({ sharedAt: shared ? new Date() : null }).where(eq(schema.interviews.id, id));
  return { shared, changed: true };
}

export async function deleteInterview(tx: Tx, ctx: Me, id: string) {
  await myInterview(tx, ctx, id);
  await tx.delete(schema.interviews).where(eq(schema.interviews.id, id));
  return { deleted: true };
}

/** The worker's clean-up (see sweep_interviews in migration 0029). */
export async function sweepInterviews(at: Date = new Date()) {
  const rows = await db.execute<{ brand_id: string; removed: number }>(sql`select * from sweep_interviews(${at.toISOString()}::timestamp, ${INTERVIEW_KEEP_DAYS})`);
  return rows.map((r) => ({ brandId: r.brand_id, removed: Number(r.removed) }));
}
