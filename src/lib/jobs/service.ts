import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import type { ActorKind, Ctx, JobStatus } from "@/lib/contracts";
import { ForbiddenError, InvalidStateError, NotFoundError, appUrl, withUser } from "@/lib/core";
import { canTransition, describeJob, jobType } from "./registry";
import { createCheckout, devCheckoutAllowed, stripe } from "./stripe";

export type JobRow = typeof schema.jobs.$inferSelect;
export type JobEventRow = typeof schema.jobEvents.$inferSelect;
type Who = { kind: ActorKind; id: string | null };

const who = (ctx: Ctx): Who => ({ kind: ctx.actor.kind === "agent" ? "agent" : "person", id: ctx.principalId });

export async function addJobEvent(tx: Tx, job: Pick<JobRow, "id" | "brandId">, kind: JobEventRow["kind"], payload: Record<string, unknown>, by: Who) {
  await tx.insert(schema.jobEvents).values({ brandId: job.brandId, jobId: job.id, kind, payload, actorKind: by.kind, actorId: by.id });
}

/** Moves a job along the state machine, with a compare-and-set on the old status, and records it. */
export async function transition(tx: Tx, job: JobRow, to: JobStatus, by: Who, opts: { set?: Partial<typeof schema.jobs.$inferInsert>; note?: string } = {}) {
  if (!canTransition(job.status, to)) throw new InvalidStateError(`This job is ${job.status.replace("_", " ")}; it can't become ${to.replace("_", " ")}`);
  const [updated] = await tx
    .update(schema.jobs)
    .set({ ...opts.set, status: to, updatedAt: new Date() })
    .where(and(eq(schema.jobs.id, job.id), eq(schema.jobs.status, job.status)))
    .returning();
  if (!updated) throw new InvalidStateError("The job changed at the same time. Try again.");
  await addJobEvent(tx, job, "status", { from: job.status, to, ...(opts.note && { note: opts.note }) }, by);
  return updated;
}

export async function loadJob(tx: Tx, jobId: string) {
  const [job] = await tx.select().from(schema.jobs).where(eq(schema.jobs.id, jobId));
  if (!job) throw new NotFoundError("Job not found");
  return job;
}

/** A job as people and AI apps see it: price, state and history, never payment ids. */
export function jobView(job: JobRow, events: JobEventRow[]) {
  const def = describeJob(job);
  return {
    jobId: job.id,
    type: job.type,
    title: def.title,
    deliverable: def.deliverable,
    status: job.status,
    awaitingPayment: awaitingPayment(job),
    priceCents: job.priceCents,
    etaDays: job.etaDays,
    fulfiller: job.fulfiller,
    ...(job.fulfiller === "ecosystem" && {
      work: { posted: Boolean(job.engagementId), duration: String(job.spec.duration ?? ""), pricing: String(job.spec.pricing ?? "") },
    }),
    details: typeof job.spec.details === "string" ? job.spec.details : "",
    result: job.result,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
    history: events.map((e): Record<string, unknown> => ({ ...e.payload, kind: e.kind, by: e.actorKind, at: e.createdAt.toISOString() })),
  };
}
export type JobView = ReturnType<typeof jobView>;

export async function getJob(tx: Tx, jobId: string) {
  const job = await loadJob(tx, jobId);
  const events = await tx.select().from(schema.jobEvents).where(eq(schema.jobEvents.jobId, jobId)).orderBy(asc(schema.jobEvents.createdAt));
  return jobView(job, events);
}

export async function listJobs(tx: Tx, brandId: string) {
  const rows = await tx.select().from(schema.jobs).where(eq(schema.jobs.brandId, brandId)).orderBy(desc(schema.jobs.createdAt)).limit(100);
  return rows.map((j) => jobView(j, []));
}

/** A fixed-price quote. Nothing is paid or started: the owner approves it next. */
export async function quoteJob(tx: Tx, ctx: Ctx, input: { type: string; details: string }) {
  const def = jobType(input.type);
  const [job] = await tx
    .insert(schema.jobs)
    .values({ brandId: ctx.brandId, type: input.type, spec: { details: input.details }, status: "quoted", priceCents: def.priceCents, etaDays: def.etaDays, createdBy: ctx.principalId })
    .returning();
  await addJobEvent(tx, job, "status", { from: null, to: "quoted" }, who(ctx));
  return getJob(tx, job.id);
}

/**
 * Runs once the owner has approved the paid_job action. Free during the beta (BETA_FREE_JOBS=1) or at no price, the
 * job starts at once; otherwise it opens a checkout and starts when payment is confirmed (job_paid in SQL).
 */
export async function approveJob(tx: Tx, ctx: Ctx, jobId: string): Promise<{ job: JobView; checkoutUrl: string | null }> {
  const job = await loadJob(tx, jobId);
  if (job.status !== "quoted") throw new InvalidStateError(`This job is ${job.status.replace("_", " ")}; only a quoted job can be approved`);
  await tx.update(schema.jobs).set({ approvedBy: ctx.principalId }).where(eq(schema.jobs.id, jobId));
  if (job.priceCents === 0 || process.env.BETA_FREE_JOBS === "1") {
    const note = job.priceCents ? "Free during the beta" : job.fulfiller === "ecosystem" ? "Billed as the work is done" : undefined;
    const approved = await transition(tx, job, "approved", who(ctx), { note });
    await transition(tx, approved, "in_progress", { kind: "system", id: null });
    return { job: await getJob(tx, jobId), checkoutUrl: null };
  }
  const back = `${appUrl()}/brands/${job.brandId}/jobs/${job.id}`;
  const [brand] = await tx.select({ name: schema.brands.name }).from(schema.brands).where(eq(schema.brands.id, job.brandId));
  const checkout = await createCheckout({ job, brandName: brand?.name ?? "", title: describeJob(job).title, back, devId: `dev_${randomUUID()}` });
  await tx.update(schema.jobs).set({ checkoutSession: checkout.id, updatedAt: new Date() }).where(eq(schema.jobs.id, jobId));
  await addJobEvent(tx, job, "progress", { note: "Checkout opened" }, who(ctx));
  return { job: await getJob(tx, jobId), checkoutUrl: checkout.url };
}

/** True when the owner approved the job and it waits for payment. */
export const awaitingPayment = (job: { status: JobStatus; checkoutSession?: string | null }) => job.status === "quoted" && Boolean(job.checkoutSession);

/**
 * Where the owner pays for an approved job: the open Stripe Checkout, a new one if it expired (approval was the
 * consent; this only lets them finish paying), or the local test checkout.
 */
export async function checkoutUrlFor(tx: Tx, ctx: Ctx, jobId: string) {
  if (ctx.role !== "owner") throw new ForbiddenError("Only the brand's owner pays for jobs");
  const job = await loadJob(tx, jobId);
  if (!awaitingPayment(job)) throw new InvalidStateError("This job isn't waiting for payment");
  const back = `${appUrl()}/brands/${job.brandId}/jobs/${job.id}`;
  if (devCheckoutAllowed()) return `${back}/checkout`;
  if (!job.checkoutSession!.startsWith("dev_")) {
    const open = await stripe().checkout.sessions.retrieve(job.checkoutSession!);
    if (open.status === "open" && open.url) return open.url;
  }
  const [brand] = await tx.select({ name: schema.brands.name }).from(schema.brands).where(eq(schema.brands.id, job.brandId));
  const fresh = await createCheckout({ job, brandName: brand?.name ?? "", title: describeJob(job).title, back, devId: `dev_${randomUUID()}` });
  await tx.update(schema.jobs).set({ checkoutSession: fresh.id, updatedAt: new Date() }).where(eq(schema.jobs.id, jobId));
  return fresh.url;
}

/** The local test checkout (no Stripe keys, never in production): the owner "pays" and the job starts. */
export async function payWithTestCheckout(tx: Tx, ctx: Ctx, jobId: string) {
  if (!devCheckoutAllowed()) throw new ForbiddenError("The test checkout is off here");
  if (ctx.role !== "owner") throw new ForbiddenError("Only the brand's owner pays for jobs");
  const job = await loadJob(tx, jobId);
  if (!awaitingPayment(job) || !job.checkoutSession!.startsWith("dev_")) throw new InvalidStateError("This job isn't waiting for a test payment");
  return job.checkoutSession!;
}

/** Cancels a job before it's paid. */
export async function cancelJob(tx: Tx, ctx: Ctx, jobId: string) {
  const job = await loadJob(tx, jobId);
  if (job.status !== "quoted" && job.status !== "draft") throw new InvalidStateError("Only a job that isn't paid yet can be cancelled here. Write to Vybd to stop paid work.");
  await transition(tx, job, "cancelled", who(ctx));
  return getJob(tx, jobId);
}

/** The owner's answer to delivered work: accept it, or send it back with what to change. */
export async function reviewJob(tx: Tx, ctx: Ctx, jobId: string, decision: { accept: true } | { accept: false; changes: string }) {
  const job = await loadJob(tx, jobId);
  if (job.status !== "delivered") throw new InvalidStateError(`This job is ${job.status.replace("_", " ")}; only delivered work can be reviewed`);
  if (decision.accept) await transition(tx, job, "accepted", who(ctx));
  else await transition(tx, job, "in_progress", who(ctx), { note: `Revision asked: ${decision.changes}` });
  return getJob(tx, jobId);
}

/** Payment confirmed for a checkout: the job starts. Called by the Stripe webhook and the local test checkout. */
export async function markJobPaid(jobId: string, session: string, paymentIntent: string | null) {
  const [row] = await db.execute<{ job_paid: string }>(sql`select job_paid(${jobId}::uuid, ${session}, ${paymentIntent})`);
  return row.job_paid as "ok" | "already" | "mismatch" | "not_found";
}

// ---------- Operators (/ops/jobs) ----------
// Operators aren't brand members: they act under their own row-level security policy (drizzle/0034_jobs.sql).

export async function opsQueue(operatorId: string) {
  return withUser(operatorId, async (tx) => {
    const rows = await tx.execute<{
      id: string;
      brand_id: string;
      brand_name: string;
      type: string;
      status: JobStatus;
      price_cents: number;
      fulfiller: string;
      operator_id: string | null;
      updated_at: Date;
    }>(sql`select * from ops_job_queue()`);
    return rows.map((r) => ({ ...r, title: describeJob(r).title }));
  });
}

export async function opsJob(operatorId: string, jobId: string) {
  return withUser(operatorId, async (tx) => {
    const view = await getJob(tx, jobId);
    const job = await loadJob(tx, jobId);
    return { ...view, brandId: job.brandId, operatorId: job.operatorId };
  });
}

type OpsAction = { claim: true } | { progress: string } | { deliver: { summary: string; links: string[] } } | { fail: string } | { reopen: true };

/** What an operator does with a job: take it, post progress, deliver the result, or mark it failed. */
export async function opsAct(operatorId: string, jobId: string, action: OpsAction) {
  return withUser(operatorId, async (tx) => {
    const job = await loadJob(tx, jobId);
    const by: Who = { kind: "operator", id: operatorId };
    if ("claim" in action) {
      if (job.operatorId && job.operatorId !== operatorId) throw new InvalidStateError("Another operator has this job");
      await tx.update(schema.jobs).set({ operatorId, updatedAt: new Date() }).where(eq(schema.jobs.id, jobId));
      await addJobEvent(tx, job, "progress", { note: "An operator took the job" }, by);
    } else if ("progress" in action) {
      await addJobEvent(tx, job, "progress", { note: action.progress }, by);
      await tx.update(schema.jobs).set({ updatedAt: new Date() }).where(eq(schema.jobs.id, jobId));
    } else if ("deliver" in action) {
      await transition(tx, job, "delivered", by, { set: { result: action.deliver } });
      await addJobEvent(tx, job, "result", { summary: action.deliver.summary, links: action.deliver.links }, by);
    } else if ("fail" in action) {
      await transition(tx, job, "failed", by, { note: action.fail });
    } else {
      await transition(tx, job, "in_progress", by, { note: "Reopened by an operator" });
    }
  });
}
