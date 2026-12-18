import "server-only";
import { and, count, desc, eq, isNotNull, or, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { InvalidStateError, NotFoundError } from "@/lib/core";
import { loadPages, normalize, sourceProblem } from "@/lib/research";

/**
 * Audience personas. Row-level security (migration 0030) shows a persona only to its author until they share it, and
 * lets only the author change it, so every function here runs as the caller.
 */

export const PERSONA_KEEP_DAYS = 60;
type Me = Pick<Ctx, "brandId" | "principalId">;
export type PersonaRow = typeof schema.personas.$inferSelect;
export type PersonaQuote = { text: string; source: "interview" | "review"; url?: string; who?: string };

export interface PersonaInput {
  personaId?: string;
  name: string;
  summary: string;
  situation?: string | null;
  goals?: string[];
  frustrations?: string[];
  buysWhere?: string | null;
  pays?: string | null;
  quotes?: { text: string; source: string }[];
}

/** The interview quotes the caller can see, with who said them: what personas are drawn from. */
export async function interviewQuotes(tx: Tx, ctx: Me, limit = 30) {
  const rows = await tx
    .select({ who: schema.interviews.who, quotes: schema.interviews.quotes, notes: schema.interviews.notes })
    .from(schema.interviews)
    .where(and(eq(schema.interviews.brandId, ctx.brandId), or(eq(schema.interviews.userId, ctx.principalId), isNotNull(schema.interviews.sharedAt))))
    .orderBy(desc(schema.interviews.updatedAt))
    .limit(200);
  return {
    rows,
    quotes: rows.flatMap((r) => r.quotes.map((quote) => ({ who: r.who, quote }))).slice(0, limit),
  };
}

/**
 * Checks every quote before anything is saved: an interview quote must be in an interview the caller can see, and a
 * review quote on its page. Loads pages, so it runs in the tool's prepare step, outside the transaction.
 */
export async function checkPersonaQuotes(tx: Tx, ctx: Me, quotes: { text: string; source: string }[]): Promise<PersonaQuote[]> {
  const { rows } = await interviewQuotes(tx, ctx);
  const urls = quotes.filter((q) => q.source !== "interview").map((q) => q.source);
  const pages = await loadPages(urls);
  const problems: string[] = [];
  const checked = quotes.map((q): PersonaQuote => {
    if (q.source === "interview") {
      const n = normalize(q.text);
      const from = rows.find((r) => [...r.quotes, r.notes ?? ""].some((t) => normalize(t).includes(n)));
      if (!from) problems.push(`"${q.text}": not in any interview you can see`);
      return { text: q.text, source: "interview", who: from?.who };
    }
    const why = sourceProblem({ url: q.source, quote: q.text }, pages);
    if (why) problems.push(`"${q.text}": ${why}`);
    return { text: q.text, source: "review", url: q.source };
  });
  if (problems.length) throw new InvalidStateError(`Nothing was saved. Fix or leave out these quotes: ${problems.join("; ")}`);
  return checked;
}

async function myPersona(tx: Tx, ctx: Me, id: string) {
  const [p] = await tx.select().from(schema.personas).where(and(eq(schema.personas.id, id), eq(schema.personas.brandId, ctx.brandId), eq(schema.personas.userId, ctx.principalId)));
  if (!p) throw new NotFoundError("No persona of yours with that id");
  return p;
}

/** Saves a persona whose quotes were already checked (checkPersonaQuotes). */
export async function savePersona(tx: Tx, ctx: Me & Pick<Ctx, "actor">, input: Omit<PersonaInput, "quotes"> & { quotes: PersonaQuote[] }) {
  const values = {
    name: input.name.trim(),
    summary: input.summary.trim(),
    situation: input.situation?.trim() || null,
    goals: input.goals ?? [],
    frustrations: input.frustrations ?? [],
    buysWhere: input.buysWhere?.trim() || null,
    pays: input.pays?.trim() || null,
    quotes: input.quotes,
  };
  if (input.personaId) {
    await myPersona(tx, ctx, input.personaId);
    await tx.update(schema.personas).set({ ...values, updatedAt: new Date() }).where(eq(schema.personas.id, input.personaId));
    return { personaId: input.personaId };
  }
  const savedBy = ctx.actor.kind === "person" ? ("person" as const) : ("agent" as const);
  const [{ id }] = await tx.insert(schema.personas).values({ brandId: ctx.brandId, userId: ctx.principalId, savedBy, ...values }).returning({ id: schema.personas.id });
  return { personaId: id };
}

/** The caller's personas and the team's shared ones, newest first. */
export async function listPersonas(tx: Tx, ctx: Me, opts: { limit?: number } = {}) {
  const where = and(eq(schema.personas.brandId, ctx.brandId), or(eq(schema.personas.userId, ctx.principalId), isNotNull(schema.personas.sharedAt)));
  const [{ total }] = await tx.select({ total: count() }).from(schema.personas).where(where);
  const rows = await tx.select().from(schema.personas).where(where).orderBy(desc(schema.personas.updatedAt)).limit(opts.limit ?? 50);
  return { total, personas: rows.map((p) => ({ ...p, mine: p.userId === ctx.principalId })) };
}

export async function getPersona(tx: Tx, ctx: Me, id: string) {
  const [p] = await tx.select().from(schema.personas).where(and(eq(schema.personas.id, id), eq(schema.personas.brandId, ctx.brandId)));
  if (!p) throw new NotFoundError("No persona with that id");
  return p;
}

export async function sharePersona(tx: Tx, ctx: Me, id: string, shared: boolean) {
  const p = await myPersona(tx, ctx, id);
  if (Boolean(p.sharedAt) === shared) return { shared, changed: false };
  await tx.update(schema.personas).set({ sharedAt: shared ? new Date() : null }).where(eq(schema.personas.id, id));
  return { shared, changed: true };
}

export async function deletePersona(tx: Tx, ctx: Me, id: string) {
  await myPersona(tx, ctx, id);
  await tx.delete(schema.personas).where(eq(schema.personas.id, id));
  return { deleted: true };
}

/** The worker's clean-up (see sweep_personas in migration 0030). */
export async function sweepPersonas(at: Date = new Date()) {
  const rows = await db.execute<{ brand_id: string; removed: number }>(sql`select * from sweep_personas(${at.toISOString()}::timestamp, ${PERSONA_KEEP_DAYS})`);
  return rows.map((r) => ({ brandId: r.brand_id, removed: Number(r.removed) }));
}
