import "server-only";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { NotFoundError } from "@/lib/core";
import { DECLINED_CLAIM_DAYS, normalize, UNSENT_CLAIM_DAYS, type BrainFact, type CheckResult } from "./checks";

/**
 * A person's research claims (private: row-level security shows each row only to its owner, migration 0022) and the
 * brand's competitor records, which only approved claims add to.
 */

export interface NewClaim {
  subject: string;
  field: string;
  claim: string;
  sourceUrl?: string | null;
  quote?: string | null;
  sourceDate?: string | null;
  question?: string | null;
}

export type ClaimRow = typeof schema.researchClaims.$inferSelect;
type Me = Pick<Ctx, "brandId" | "principalId">;

const mine = (ctx: Me) => and(eq(schema.researchClaims.brandId, ctx.brandId), eq(schema.researchClaims.userId, ctx.principalId));

/**
 * Saves claims to the caller's private research. A claim they already saved (same subject, field, source and wording,
 * ignoring case and punctuation) isn't saved twice: its existing id comes back instead. Returns an id per claim, in order.
 */
export async function saveClaims(tx: Tx, ctx: Me & Pick<Ctx, "actor">, kind: string, claims: NewClaim[]) {
  if (!claims.length) return { claimIds: [] as string[], skipped: 0 };
  const sig = (c: { subject: string; field: string; claim: string; sourceUrl?: string | null }) =>
    [normalize(c.subject), c.field, normalize(c.claim), c.sourceUrl?.trim() ?? ""].join("\u0000");
  const subjects = [...new Set(claims.map((c) => c.subject.trim().toLowerCase()))];
  const existing = await tx
    .select({ id: schema.researchClaims.id, subject: schema.researchClaims.subject, field: schema.researchClaims.field, claim: schema.researchClaims.claim, sourceUrl: schema.researchClaims.sourceUrl })
    .from(schema.researchClaims)
    .where(and(mine(ctx), eq(schema.researchClaims.kind, kind), inArray(sql`lower(${schema.researchClaims.subject})`, subjects)));
  const known = new Map(existing.map((e) => [sig(e), e.id]));
  const fresh: NewClaim[] = [];
  const slots = claims.map((c) => {
    const k = sig(c);
    if (known.has(k)) return known.get(k)!;
    known.set(k, "");
    fresh.push(c);
    return null;
  });
  const rows = fresh.length
    ? await tx
        .insert(schema.researchClaims)
        .values(
          fresh.map((c) => ({
            brandId: ctx.brandId,
            userId: ctx.principalId,
            kind,
            subject: c.subject.trim(),
            field: c.field,
            claim: c.claim.trim(),
            sourceUrl: c.sourceUrl?.trim() || null,
            quote: c.quote?.trim() || null,
            sourceDate: c.sourceDate || null,
            question: c.question?.trim() || null,
            savedBy: ctx.actor.kind === "person" ? ("person" as const) : ("agent" as const),
          })),
        )
        .returning({ id: schema.researchClaims.id })
    : [];
  // A repeat inside the same call points at the copy saved for its first appearance.
  const newIds = new Map(fresh.map((c, n) => [sig(c), rows[n].id]));
  return { claimIds: slots.map((id, n) => id || newIds.get(sig(claims[n]))!), skipped: claims.length - fresh.length };
}

/** The caller's claims with these ids, in the order asked. Throws if any isn't theirs. */
export async function getClaims(tx: Tx, ctx: Me, ids: string[]): Promise<ClaimRow[]> {
  const rows = await tx.select().from(schema.researchClaims).where(and(mine(ctx), inArray(schema.researchClaims.id, ids)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length) throw new NotFoundError(`Not in your research: ${missing.join(", ")}`);
  return ids.map((id) => byId.get(id)!);
}

export async function listClaims(tx: Tx, ctx: Me, opts: { kind?: string; subject?: string; limit?: number; offset?: number } = {}) {
  const where = and(
    mine(ctx),
    opts.kind ? eq(schema.researchClaims.kind, opts.kind) : undefined,
    opts.subject ? sql`lower(${schema.researchClaims.subject}) = lower(${opts.subject})` : undefined,
  );
  const rows = await tx
    .select()
    .from(schema.researchClaims)
    .where(where)
    .orderBy(desc(schema.researchClaims.createdAt), asc(schema.researchClaims.id))
    .limit(Math.min(Math.max(opts.limit ?? 30, 1), 100))
    .offset(Math.max(opts.offset ?? 0, 0));
  const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(schema.researchClaims).where(where);
  const proposals = await proposalsOf(tx, ctx);
  return { total: count.n, claims: rows.map((r) => ({ ...r, state: stateOf(r, proposals.get(r.id)) })) };
}

export type ClaimState = "saved" | "needs_fixing" | "ready" | "waiting_for_owner" | "not_accepted";

/**
 * Where the caller's proposed claims stand, from their propose_to_brain requests (newest decides): waiting, or
 * decided without it (rejected, failed, or left out of a batch the owner approved in part).
 */
export async function proposalsOf(tx: Tx, ctx: Me): Promise<Map<string, "waiting" | "declined">> {
  const rows = await tx
    .select({ status: schema.actions.status, input: schema.actions.input, approvedInput: schema.actions.approvedInput })
    .from(schema.actions)
    .where(and(eq(schema.actions.brandId, ctx.brandId), eq(schema.actions.principalId, ctx.principalId), eq(schema.actions.tool, "propose_to_brain")))
    .orderBy(asc(schema.actions.createdAt));
  const out = new Map<string, "waiting" | "declined">();
  const ids = (input: unknown) => ((input as { claims?: { id?: string }[] } | null)?.claims ?? []).map((c) => String(c.id));
  for (const r of rows) {
    const approved = new Set(ids(r.approvedInput ?? r.input));
    for (const id of ids(r.input)) {
      if (r.status === "pending_approval" || r.status === "approved") out.set(id, "waiting");
      else if (r.status !== "executed" || !approved.has(id)) out.set(id, "declined");
      else out.delete(id);
    }
  }
  return out;
}

export function stateOf(r: Pick<ClaimRow, "check">, proposal?: "waiting" | "declined"): ClaimState {
  if (proposal === "waiting") return "waiting_for_owner";
  if (proposal === "declined") return "not_accepted";
  if (!r.check) return "saved";
  return (r.check as unknown as CheckResult).passed ? "ready" : "needs_fixing";
}

export async function storeChecks(tx: Tx, ctx: Me, results: Map<string, CheckResult>) {
  for (const [id, check] of results) {
    await tx
      .update(schema.researchClaims)
      .set({ check: check as unknown as Record<string, unknown>, checkedAt: new Date(check.checkedAt), updatedAt: new Date() })
      .where(and(mine(ctx), eq(schema.researchClaims.id, id)));
  }
}

/** Deletes the caller's claims: once a claim is in the brain, the brain's copy is the one that's kept. */
export async function deleteClaims(tx: Tx, ctx: Me, ids: string[]) {
  if (ids.length) await tx.delete(schema.researchClaims).where(and(mine(ctx), inArray(schema.researchClaims.id, ids)));
}

/**
 * Deletes everyone's stale claims (drizzle/0023): never sent to the owner within UNSENT_CLAIM_DAYS of saving, or
 * decided without them more than DECLINED_CLAIM_DAYS ago. Spans brands and people, so it runs as a database function.
 */
export async function sweepResearchClaims(at: Date = new Date()) {
  const rows = await db.execute<{ brand_id: string; removed: number }>(
    sql`select * from sweep_research_claims(${at.toISOString()}::timestamp, ${UNSENT_CLAIM_DAYS}, ${DECLINED_CLAIM_DAYS})`,
  );
  return rows.map((r) => ({ brandId: r.brand_id, removed: Number(r.removed) }));
}

// ---------- The brand's competitors ----------

/** Competitor facts for these subjects (by name, any case), for duplicate and clash checks. */
export async function brainFactsFor(tx: Tx, brandId: string, subjects: string[]): Promise<BrainFact[]> {
  const names = [...new Set(subjects.map((s) => s.trim().toLowerCase()))];
  if (!names.length) return [];
  return tx
    .select({ subject: schema.competitors.name, field: schema.competitorFacts.field, claim: schema.competitorFacts.claim })
    .from(schema.competitorFacts)
    .innerJoin(schema.competitors, eq(schema.competitors.id, schema.competitorFacts.competitorId))
    .where(and(eq(schema.competitors.brandId, brandId), inArray(sql`lower(${schema.competitors.name})`, names)));
}

/** Finds the competitor by name (any case) or adds it. */
export async function competitorId(tx: Tx, ctx: Me, name: string) {
  const [found] = await tx
    .select({ id: schema.competitors.id })
    .from(schema.competitors)
    .where(and(eq(schema.competitors.brandId, ctx.brandId), sql`lower(${schema.competitors.name}) = lower(${name.trim()})`));
  if (found) return found.id;
  const [row] = await tx.insert(schema.competitors).values({ brandId: ctx.brandId, name: name.trim(), createdBy: ctx.principalId }).returning({ id: schema.competitors.id });
  return row.id;
}

export async function addFact(
  tx: Tx,
  ctx: Me,
  f: { subject: string; field: string; claim: string; sourceUrl: string; quote: string; sourceDate: string | null; checkedAt: string; sources: number },
) {
  const cid = await competitorId(tx, ctx, f.subject);
  const [row] = await tx
    .insert(schema.competitorFacts)
    .values({
      brandId: ctx.brandId,
      competitorId: cid,
      field: f.field,
      claim: f.claim,
      sourceUrl: f.sourceUrl,
      quote: f.quote,
      sourceDate: f.sourceDate,
      checkedAt: new Date(f.checkedAt),
      sources: f.sources,
      addedBy: ctx.principalId,
    })
    .returning({ id: schema.competitorFacts.id });
  await tx.update(schema.competitors).set({ updatedAt: new Date() }).where(eq(schema.competitors.id, cid));
  return row.id;
}

export interface CompetitorRecord {
  id: string;
  name: string;
  updatedAt: Date;
  facts: {
    id: string;
    field: string;
    claim: string;
    sourceUrl: string;
    quote: string;
    sourceDate: string | null;
    checkedAt: Date;
    sources: number;
    /** Past its shelf life: check it again before relying on it. */
    outOfDate: boolean;
  }[];
}

/** The brand's competitors with their facts, newest first. */
export async function listCompetitors(tx: Tx, brandId: string, shelfLife: (field: string) => number, opts: { name?: string } = {}): Promise<CompetitorRecord[]> {
  const comps = await tx
    .select()
    .from(schema.competitors)
    .where(and(eq(schema.competitors.brandId, brandId), opts.name ? sql`lower(${schema.competitors.name}) = lower(${opts.name.trim()})` : undefined))
    .orderBy(desc(schema.competitors.updatedAt));
  if (!comps.length) return [];
  const facts = await tx
    .select()
    .from(schema.competitorFacts)
    .where(inArray(schema.competitorFacts.competitorId, comps.map((c) => c.id)))
    .orderBy(asc(schema.competitorFacts.field), desc(schema.competitorFacts.createdAt));
  const now = Date.now();
  return comps.map((c) => ({
    id: c.id,
    name: c.name,
    updatedAt: c.updatedAt,
    facts: facts
      .filter((f) => f.competitorId === c.id)
      .map((f) => {
        const from = f.sourceDate ? new Date(`${f.sourceDate}T00:00:00Z`).getTime() : f.checkedAt.getTime();
        return {
          id: f.id,
          field: f.field,
          claim: f.claim,
          sourceUrl: f.sourceUrl,
          quote: f.quote,
          sourceDate: f.sourceDate,
          checkedAt: f.checkedAt,
          sources: f.sources,
          outOfDate: (now - from) / 86_400_000 > shelfLife(f.field),
        };
      }),
  }));
}
