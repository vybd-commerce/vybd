import "server-only";
import { eq, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import type { Ctx, JobStatus } from "@/lib/contracts";
import { InvalidStateError, NotFoundError } from "@/lib/core";
import { WebhookEvent, templates, work, type Template } from "@/lib/work";
import { getJob, loadJob, transition } from "./service";
import { devCheckoutAllowed } from "./stripe";

/**
 * Ecosystem jobs: work a contributor does through vybd-work. The job is ours (quote, approval, payment, history); the
 * engagement behind it is vybd-work's. One-off fixed-price work is prepaid in the job price; anything else is billed
 * later through charges (CONTRACT.md §3.6).
 */

export const WORK_PREFIX = "work:";
export const isWorkType = (type: string) => type.startsWith(WORK_PREFIX);

/** What the brand pays up front: the fixed reward plus Vybd's fee for one-off work; nothing for billed work. */
export function upfrontCents(t: Template) {
  if (t.duration !== "one_off") return 0;
  const fixed = t.pricing.filter((p) => p.model === "fixed").reduce((n, p) => n + ("amountCents" in p ? p.amountCents : 0), 0);
  return Math.round(fixed * (1 + t.feePct / 100));
}

/** How the template is paid, in plain words, for quotes. */
export function pricingWords(t: Template) {
  return t.pricing
    .map((p) => {
      if (p.model === "fixed") return `$${p.amountCents / 100} per task`;
      if (p.model === "commission") return `${p.pct}% commission on verified ${p.outcomeKind ?? "deals"}`;
      if (p.model === "per_unit") return `$${p.unitCents / 100} per unit`;
      if (p.model === "retainer") return `$${p.amountCents / 100} retainer per period`;
      return "";
    })
    .filter(Boolean)
    .concat(`plus a ${t.feePct}% Vybd fee`)
    .join(", ");
}

export async function findTemplate(key: string) {
  const t = (await templates()).find((x) => x.key === key);
  if (!t) throw Object.assign(new Error(`No Vybd Work template "${key}". Call list_work_templates.`), { status: 404 });
  return t;
}

/** A quote for ecosystem work. Like quote_job, it costs nothing; approve_job approves it. */
export async function quoteWork(tx: Tx, ctx: Ctx, input: { template: string; details: string; spec?: Record<string, unknown>; terms?: Record<string, unknown> }) {
  const t = await findTemplate(input.template);
  const [job] = await tx
    .insert(schema.jobs)
    .values({
      brandId: ctx.brandId,
      type: `${WORK_PREFIX}${t.key}`,
      fulfiller: "ecosystem",
      spec: {
        details: input.details,
        title: t.title,
        deliverable: t.deliverable ?? "",
        duration: t.duration,
        pricing: pricingWords(t),
        workSpec: input.spec ?? {},
        terms: input.terms ?? {},
      },
      status: "quoted",
      priceCents: upfrontCents(t),
      etaDays: t.etaDays ?? 14,
      createdBy: ctx.principalId,
    })
    .returning();
  await tx.insert(schema.jobEvents).values({ brandId: ctx.brandId, jobId: job.id, kind: "status", payload: { from: null, to: "quoted" }, actorKind: ctx.actor.kind === "agent" ? "agent" : "person", actorId: ctx.principalId });
  return getJob(tx, job.id);
}

type ToPost = { id: string; brand_id: string; brand_name: string; type: string; spec: Record<string, unknown>; posted_by: string | null; price_cents: number };

/** Posts one paid ecosystem job to vybd-work as an engagement. Idempotent: the job id is the idempotency key. */
async function post(j: ToPost, link: (engagementId: string, taskId: string | null) => Promise<unknown>) {
  if (!j.posted_by) return false;
  const res = await work().createEngagement(
    {
      jobId: j.id,
      brand: { id: j.brand_id, name: j.brand_name },
      postedBy: j.posted_by,
      template: j.type.slice(WORK_PREFIX.length),
      spec: { ...(j.spec.workSpec as Record<string, unknown>), details: j.spec.details },
      terms: (j.spec.terms as Record<string, unknown>) ?? {},
      prepaid: j.price_cents > 0,
    },
    `job:${j.id}`,
  );
  await link(res.id, res.taskId ?? null);
  return true;
}

/**
 * Every paid ecosystem job not yet in vybd-work gets its engagement. The worker runs this on its sweep, and the app
 * calls it right after a payment, so a vybd-work outage only delays the post.
 */
export async function postPendingWork() {
  const rows = await db.execute<ToPost>(sql`select * from work_jobs_to_post()`);
  let posted = 0;
  for (const j of rows) {
    try {
      if (await post(j, (eng, task) => db.execute(sql`select set_job_engagement(${j.id}::uuid, ${eng}, ${task})`))) posted++;
    } catch (err) {
      console.warn(`[work] couldn't post job ${j.id} yet`, (err as Error).message);
    }
  }
  return posted;
}

/** Right after approval, inside its transaction: post a billed (or beta-free) job at once. The sweep retries a failure. */
export async function postNow(tx: Tx, jobId: string) {
  const job = await loadJob(tx, jobId);
  if (job.fulfiller !== "ecosystem" || job.status !== "in_progress" || job.engagementId) return;
  const [brand] = await tx.select({ name: schema.brands.name }).from(schema.brands).where(eq(schema.brands.id, job.brandId));
  try {
    await post(
      { id: job.id, brand_id: job.brandId, brand_name: brand?.name ?? "", type: job.type, spec: job.spec, posted_by: job.approvedBy ?? job.createdBy, price_cents: job.priceCents },
      async (eng, task) => {
        await tx.update(schema.jobs).set({ engagementId: eng, workTaskId: task, updatedAt: new Date() }).where(eq(schema.jobs.id, jobId));
        await tx.insert(schema.jobEvents).values({ brandId: job.brandId, jobId, kind: "progress", payload: { note: "Posted to Vybd Work, waiting for a contributor" }, actorKind: "system" });
      },
    );
  } catch (err) {
    console.warn(`[work] couldn't post job ${jobId} now; the sweep retries`, (err as Error).message);
  }
}

/** The engagement behind a job, for the brand's review screen and its AI. */
export async function workFor(tx: Tx, ctx: Ctx, jobId: string) {
  const job = await loadJob(tx, jobId);
  if (job.fulfiller !== "ecosystem") throw new InvalidStateError("This job isn't Vybd Work");
  if (!job.engagementId) throw new InvalidStateError("This job hasn't reached Vybd Work yet. It's posted once it's paid; try again in a minute.");
  return { job, engagement: await work().engagement(job.engagementId, ctx.principalId) };
}

/** The owner's decision on a contributor's submitted task (one-off work). vybd-work's webhook confirms it later. */
export async function reviewWorkTask(tx: Tx, ctx: Ctx, jobId: string, decision: { accept: true } | { accept: false; changes: string }) {
  const job = await loadJob(tx, jobId);
  if (!job.workTaskId) throw new InvalidStateError("This job has no Vybd Work task to review");
  if (job.status !== "delivered") throw new InvalidStateError(`This job is ${job.status.replace("_", " ")}; only delivered work can be reviewed`);
  const state = await work().reviewTask(job.workTaskId, decision.accept ? { decision: "accept" } : { decision: "changes", note: decision.changes }, ctx.principalId);
  const by = { kind: ctx.actor.kind === "agent" ? ("agent" as const) : ("person" as const), id: ctx.principalId };
  await transition(tx, job, decision.accept ? "accepted" : "in_progress", by, { note: decision.accept ? undefined : `Changes asked: ${decision.changes}`, set: {} });
  return { state, job: await getJob(tx, jobId) };
}

/**
 * How each webhook event shows on the job, and where it moves it (CONTRACT.md §3.3). Task events move one-off jobs
 * only; apply_work_event ignores them for ongoing work, whose job follows the engagement.
 */
export function eventEffect(e: WebhookEvent): { kind: "progress" | "message" | "result"; note: string; to: JobStatus | null; result: { summary: string; links: string[] } | null } {
  const who = e.contributor?.displayName ?? "A contributor";
  switch (e.event) {
    case "task.claimed":
      return { kind: "progress", note: `Claimed by ${who}`, to: null, result: null };
    case "task.released":
    case "task.expired":
      return { kind: "progress", note: "Open again, waiting for a contributor", to: null, result: null };
    case "task.submitted": {
      const summary = e.task?.submission?.summary ?? "";
      const evidence = e.task?.submission?.evidenceCount ?? 0;
      const pieces = evidence === 1 ? "1 piece of evidence" : `${evidence} pieces of evidence`;
      return { kind: "result", note: `${who} submitted the work${evidence ? ` with ${pieces}` : ""}`, to: "delivered", result: { summary, links: [] } };
    }
    case "task.changes_requested":
      return { kind: "progress", note: "Sent back for changes", to: "in_progress", result: null };
    case "task.accepted":
      return { kind: "progress", note: "Work accepted", to: "accepted", result: null };
    case "task.cancelled":
      return { kind: "progress", note: "Task cancelled", to: "cancelled", result: null };
    case "engagement.ended":
      return { kind: "progress", note: "The engagement ended", to: "accepted", result: null };
    case "engagement.cancelled":
      return { kind: "progress", note: "The engagement was cancelled", to: "cancelled", result: null };
    case "engagement.assigned":
      return { kind: "progress", note: `${who} is on it`, to: null, result: null };
    case "engagement.application_received":
      return { kind: "message", note: `${who} applied: ${e.application?.pitch ?? ""}`.trim(), to: null, result: null };
    case "engagement.paused":
    case "engagement.resumed":
      return { kind: "progress", note: `Engagement ${e.event.split(".")[1]}`, to: null, result: null };
    case "charge.due":
      return { kind: "progress", note: `Charge due: $${(e.charge?.amountCents ?? 0) / 100}`, to: null, result: null };
    default:
      if (e.outcome) return { kind: "message", note: `${who} ${e.event.replace("outcome.", "")} an outcome (${e.outcome.kind}): ${e.outcome.summary}`, to: null, result: null };
      if (e.request) return { kind: "message", note: `${who} ${e.event === "request.opened" ? "asks for" : "withdrew"} ${e.request.kind}: ${e.request.message}`, to: null, result: null };
      return { kind: "progress", note: e.event, to: null, result: null };
  }
}

/**
 * A verified vybd-work webhook. Returns what the route answers: 'retry' when the job isn't linked to the engagement
 * yet (vybd-work retries), otherwise done. Text from contributors lands in the job's history, which get_job marks as
 * outside content.
 */
export async function applyWorkEvent(delivery: string, e: WebhookEvent) {
  const fx = eventEffect(e);
  const payload = {
    event: e.event,
    note: fx.note.slice(0, 4000),
    ...(e.contributor && { contributor: e.contributor.displayName }),
    ...(e.outcome && { outcomeId: e.outcome.id, outcomeKind: e.outcome.kind, valueCents: e.outcome.valueCents }),
    ...(e.request && { requestId: e.request.id, requestKind: e.request.kind }),
    ...(e.application && { applicationId: e.application.id }),
    ...(e.charge && { chargeId: e.charge.id, amountCents: e.charge.amountCents }),
  };
  const [row] = await db.execute<{ r: string }>(
    sql`select apply_work_event(${delivery}, ${e.event}, ${e.jobId}::uuid, ${e.engagementId}, ${fx.kind}::job_event_kind, ${JSON.stringify(payload)}::jsonb, ${fx.to}::job_status, ${fx.result ? JSON.stringify(fx.result) : null}::jsonb) as r`,
  );
  if (row.r === "ok" && e.event === "charge.due" && e.charge) await collectCharge(e.charge.id);
  return row.r as "ok" | "duplicate" | "retry" | "unknown_job" | "wrong_engagement";
}

/**
 * charge.due: collect it from the brand and report back. Saved cards (Stripe SetupIntent, off-session charges) are
 * not built yet, so outside local development the charge is reported failed with a retry and the owner sees it.
 */
async function collectCharge(chargeId: string) {
  // STUB: charge the brand's saved payment method off-session (Stripe), then chargePaid with the PaymentIntent id.
  if (devCheckoutAllowed()) await work().chargePaid(chargeId, `dev_test_${chargeId}`);
  else await work().chargeFailed(chargeId, "no_payment_method", true);
}

/** The owner's other decisions in an engagement: verify an outcome, answer a request, choose an applicant. */
export async function decideInWork(
  tx: Tx,
  ctx: Ctx,
  jobId: string,
  d:
    | { verify: { outcomeId: string; decision: "verify" | "dispute" | "reject"; note?: string; valueCents?: number } }
    | { respond: { requestId: string; decision: "fulfilled" | "declined"; note?: string } }
    | { choose: { applicationId: string } },
) {
  const job = await loadJob(tx, jobId);
  if (!job.engagementId) throw new NotFoundError("This job has no Vybd Work engagement yet");
  const by = { kind: ctx.actor.kind === "agent" ? ("agent" as const) : ("person" as const), id: ctx.principalId };
  let state: string;
  let note: string;
  if ("verify" in d) {
    const v = d.verify;
    if (v.decision !== "verify" && !v.note) throw Object.assign(new Error("Say why, for the contributor"), { status: 400 });
    state = await work().verifyOutcome(
      v.outcomeId,
      v.decision === "verify" ? { decision: "verify", ...(v.valueCents !== undefined && { valueCents: v.valueCents }) } : { decision: v.decision, note: v.note! },
      ctx.principalId,
    );
    note = `Outcome ${state}${v.note ? `: ${v.note}` : ""}`;
  } else if ("respond" in d) {
    state = await work().respondRequest(d.respond.requestId, { decision: d.respond.decision, ...(d.respond.note && { note: d.respond.note }) }, ctx.principalId);
    note = `Request ${state}${d.respond.note ? `: ${d.respond.note}` : ""}`;
  } else {
    state = await work().assign(job.engagementId, d.choose.applicationId, ctx.principalId);
    note = "Applicant chosen";
  }
  await tx.insert(schema.jobEvents).values({ brandId: job.brandId, jobId, kind: "progress", payload: { note }, actorKind: by.kind, actorId: by.id });
  await tx.update(schema.jobs).set({ updatedAt: new Date() }).where(eq(schema.jobs.id, jobId));
  return { state, job: await getJob(tx, jobId) };
}
