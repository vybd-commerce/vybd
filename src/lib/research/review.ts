import "server-only";
import { and, eq, inArray, ne } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import type { ApprovalGate, Ctx } from "@/lib/contracts";
import { audit, emit, ForbiddenError, InvalidStateError, NotFoundError, withBrand } from "@/lib/core";

/**
 * A teammate's second look (status doc, "How research reaches the brain", step 4). Claims flagged by the checks
 * (prices, single-source claims, clashes with the brain) are read by a teammate before the owner can approve the
 * request: someone who is neither the person who proposed it nor the owner. They strike what they don't trust; the
 * owner then approves from the rest. A brand with no such teammate skips it, and the owner's card says so.
 *
 * The owner may name reviewers (research_reviewers). Then only they can give the look, until the request has waited
 * REVIEW_OPEN_AFTER_HOURS: after that any eligible teammate can, so nothing stalls if they're away. A named reviewer
 * who proposed the request can't review it; if that leaves nobody named, it's open to everyone at once.
 */

export const REVIEW_OPEN_AFTER_HOURS = 72;

export type SecondLook = "needed" | "no_teammate" | "none";

type Claim = { needsSecondLook?: boolean };
const claimsOf = (input: Record<string, unknown>) => (Array.isArray(input.claims) ? (input.claims as Claim[]) : []);
/** Positions of the claims the checks flagged. */
export const flaggedOf = (input: Record<string, unknown>) => claimsOf(input).flatMap((c, n) => (c.needsSecondLook ? [n] : []));

/** The teammates the owner named as research reviewers (none: anyone eligible). */
export async function reviewersOf(tx: Tx, brandId: string): Promise<string[]> {
  // Only people still on the team (and not the owner): someone removed since can't hold a request up.
  const rows = await tx
    .select({ id: schema.researchReviewers.userId })
    .from(schema.researchReviewers)
    .innerJoin(schema.members, and(eq(schema.members.brandId, schema.researchReviewers.brandId), eq(schema.members.userId, schema.researchReviewers.userId)))
    .where(and(eq(schema.researchReviewers.brandId, brandId), ne(schema.members.role, "owner")));
  return rows.map((r) => r.id);
}

/** Replaces the named reviewers. Each must be on the team and not the owner. */
export async function setReviewers(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId">, userIds: string[]) {
  const ids = [...new Set(userIds)];
  if (ids.length) {
    const members = await tx
      .select({ id: schema.members.userId, role: schema.members.role })
      .from(schema.members)
      .where(and(eq(schema.members.brandId, ctx.brandId), inArray(schema.members.userId, ids)));
    const roleOf = new Map(members.map((m) => [m.id, m.role]));
    for (const id of ids) {
      if (!roleOf.has(id)) throw new InvalidStateError("Reviewers must be on the team");
      if (roleOf.get(id) === "owner") throw new InvalidStateError("The owner decides research requests, so can't also be a reviewer");
    }
  }
  const before = await reviewersOf(tx, ctx.brandId);
  await tx.delete(schema.researchReviewers).where(eq(schema.researchReviewers.brandId, ctx.brandId));
  if (ids.length) await tx.insert(schema.researchReviewers).values(ids.map((userId) => ({ brandId: ctx.brandId, userId, addedBy: ctx.principalId })));
  const changed = before.length !== ids.length || before.some((id) => !ids.includes(id));
  return { reviewers: ids.length, changed };
}

/**
 * Who may give a request its second look right now: the named reviewers (but not the proposer), or, with none of
 * those, or once the request has waited REVIEW_OPEN_AFTER_HOURS, any teammate who is neither the proposer nor the owner.
 * `named` lists the reviewers it's waiting for while only they can look.
 */
export function lookersFor(action: { principalId: string; createdAt: Date }, reviewers: string[], now = new Date()) {
  const named = reviewers.filter((id) => id !== action.principalId);
  const openAt = new Date(action.createdAt.getTime() + REVIEW_OPEN_AFTER_HOURS * 3600_000);
  const onlyNamed = named.length > 0 && now < openAt;
  return { named: onlyNamed ? named : [], openAt: onlyNamed ? openAt : null };
}

/** Whether a request with these claims needs a second look, and whether anyone can give it. */
export async function secondLookFor(tx: Tx, brandId: string, proposerId: string, claims: Claim[]): Promise<SecondLook> {
  if (!claims.some((c) => c.needsSecondLook)) return "none";
  const [someone] = await tx
    .select({ id: schema.members.userId })
    .from(schema.members)
    .where(and(eq(schema.members.brandId, brandId), ne(schema.members.role, "owner"), ne(schema.members.userId, proposerId)))
    .limit(1);
  return someone ? "needed" : "no_teammate";
}

export async function reviewsOf(tx: Tx, actionIds: string[]) {
  if (!actionIds.length) return new Map<string, typeof schema.researchReviews.$inferSelect>();
  const rows = await tx.select().from(schema.researchReviews).where(inArray(schema.researchReviews.actionId, actionIds));
  return new Map(rows.map((r) => [r.actionId, r]));
}

/** propose_to_brain's approval gate: no approving before the second look; struck claims can't be approved. */
export async function researchGate(tx: Tx, action: { id: string; input: Record<string, unknown> }): Promise<ApprovalGate> {
  if (action.input.secondLook !== "needed") return {};
  const review = (await reviewsOf(tx, [action.id])).get(action.id);
  if (!review) return { blocked: "This is waiting for a teammate's second look at its flagged claims. You can reject it now, or approve once they've looked." };
  return { exclude: review.struck };
}

/** Records a teammate's second look: `keep` holds the flagged claims (positions) they keep; the other flagged ones are struck. */
export async function recordReview(ctx: Ctx, actionId: string, keep: number[]) {
  if (ctx.actor.kind !== "person") throw new ForbiddenError("A second look is given by a person, on the web, not by an AI");
  return withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, async (tx) => {
    const [action] = await tx.select().from(schema.actions).where(and(eq(schema.actions.id, actionId), eq(schema.actions.brandId, ctx.brandId))).for("update");
    if (!action || action.tool !== "propose_to_brain") throw new NotFoundError("That research request wasn't found");
    if (action.status !== "pending_approval") throw new InvalidStateError("The owner has already decided this request");
    if (action.input.secondLook !== "needed") throw new InvalidStateError("This request doesn't need a second look");
    if (action.principalId === ctx.principalId) throw new ForbiddenError("Someone other than the person who proposed it gives the second look");
    if (ctx.role === "owner") throw new ForbiddenError("The owner decides the request; a teammate gives the second look");
    if ((await reviewsOf(tx, [actionId])).has(actionId)) throw new InvalidStateError("A teammate has already given this its second look");
    const { named } = lookersFor(action, await reviewersOf(tx, ctx.brandId));
    if (named.length && !named.includes(ctx.principalId)) {
      throw new ForbiddenError(`The owner named other reviewers for research. It opens to everyone ${REVIEW_OPEN_AFTER_HOURS} hours after it was sent.`);
    }
    const flagged = flaggedOf(action.input);
    const kept = new Set(keep);
    if ([...kept].some((n) => !flagged.includes(n))) throw new InvalidStateError("Only the flagged claims are reviewed");
    const struck = flagged.filter((n) => !kept.has(n));
    await tx.insert(schema.researchReviews).values({ brandId: ctx.brandId, actionId, reviewerId: ctx.principalId, struck });
    await audit(tx, {
      brandId: ctx.brandId,
      principalId: ctx.principalId,
      actor: ctx.actor,
      event: "research.review.done",
      actionId,
      refs: { kept: flagged.length - struck.length, struck: struck.length },
    });
    await emit(tx, { name: "research.review.done", brandId: ctx.brandId, actor: ctx.actor, payload: { actionId } });
    return { kept: flagged.length - struck.length, struck: struck.length };
  });
}

/** Requests waiting for this person's second look: not their own, and never for the owner. */
export async function waitingForMyLook(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId" | "role">) {
  if (ctx.role === "owner") return [];
  const rows = await tx
    .select({ id: schema.actions.id, principalId: schema.actions.principalId, input: schema.actions.input, createdAt: schema.actions.createdAt })
    .from(schema.actions)
    .where(
      and(
        eq(schema.actions.brandId, ctx.brandId),
        eq(schema.actions.tool, "propose_to_brain"),
        eq(schema.actions.status, "pending_approval"),
        ne(schema.actions.principalId, ctx.principalId),
      ),
    )
    .orderBy(schema.actions.createdAt);
  const reviewers = await reviewersOf(tx, ctx.brandId);
  const needing = rows.filter((r) => {
    if (r.input.secondLook !== "needed") return false;
    const { named } = lookersFor(r, reviewers);
    return !named.length || named.includes(ctx.principalId);
  });
  const reviewed = await reviewsOf(tx, needing.map((r) => r.id));
  return needing.filter((r) => !reviewed.has(r.id));
}
