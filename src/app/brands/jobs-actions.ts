"use server";

import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import type { ToolOutcome } from "@/lib/contracts";
import { NotFoundError, withBrand } from "@/lib/core";
import { markJobPaid, payWithTestCheckout, postPendingWork } from "@/lib/jobs";
import { requirePrincipal } from "@/lib/session";
import { memberCtx } from "@/lib/surfaces";
import { runner } from "@/lib/system";

async function ctxFor(brandId: string) {
  const { userId } = await requirePrincipal(`/brands/${brandId}/jobs`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) throw new NotFoundError("Brand not found");
  return ctx;
}

/** A short line for the page after a job action, by outcome. */
function said(out: ToolOutcome, done: string) {
  switch (out.status) {
    case "done":
      return done;
    case "pending_approval":
      return "Sent to the owner for approval.";
    case "blocked":
      return `Not done: ${out.reasons.join(". ")}.`;
    case "failed":
      return `Not done: ${out.error}`;
    case "denied":
      return `Not done: ${out.message}`;
  }
}

const back = (path: string, notice: string) => redirect(`${path}?notice=${encodeURIComponent(notice)}`);

export async function quoteJobAction(form: FormData) {
  const brandId = String(form.get("brandId") ?? "");
  const ctx = await ctxFor(brandId);
  const out = await runner.run("quote_job", { type: String(form.get("type") ?? ""), details: String(form.get("details") ?? "") }, ctx, { idempotencyKey: randomUUID() });
  if (out.status === "done") redirect(`/brands/${brandId}/jobs/${(out.output as { jobId: string }).jobId}`);
  back(`/brands/${brandId}/jobs`, said(out, "Quoted."));
}

export async function jobAction(form: FormData) {
  const brandId = String(form.get("brandId") ?? "");
  const jobId = String(form.get("jobId") ?? "");
  const ctx = await ctxFor(brandId);
  const path = `/brands/${brandId}/jobs/${jobId}`;
  const what = String(form.get("do") ?? "");
  const run = (tool: string, input: Record<string, unknown>) => runner.run(tool, { jobId, ...input }, ctx, { idempotencyKey: `${tool}:${jobId}:${what}:${randomUUID()}` });
  if (what === "approve") {
    const out = await run("approve_job", {});
    if (out.status === "done") {
      const { checkoutUrl } = out.output as { checkoutUrl: string | null };
      if (checkoutUrl) redirect(checkoutUrl);
    }
    back(path, said(out, "Approved. The work has started."));
  }
  if (what === "cancel") back(path, said(await run("cancel_job", {}), "Cancelled."));
  if (what === "accept") back(path, said(await run("review_job", { accept: true }), "Accepted. Thank you."));
  if (what === "revise") back(path, said(await run("review_job", { accept: false, changes: String(form.get("changes") ?? "") }), "Sent back to the operator."));
  back(path, "Nothing to do.");
}

/** The local test checkout's pay button. */
export async function testPayAction(form: FormData) {
  const brandId = String(form.get("brandId") ?? "");
  const jobId = String(form.get("jobId") ?? "");
  const ctx = await ctxFor(brandId);
  const session = await withBrand({ brandId, userId: ctx.principalId }, (tx, role) => payWithTestCheckout(tx, { ...ctx, role }, jobId));
  const result = await markJobPaid(jobId, session, null);
  if (result === "ok") await postPendingWork().catch((err) => console.warn("[work] post after payment failed", err));
  back(`/brands/${brandId}/jobs/${jobId}`, result === "ok" ? "Paid (test). The work has started." : "That payment was already recorded.");
}
