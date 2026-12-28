"use server";

import { createHash } from "node:crypto";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { chatEnabled, ForbiddenError, InvalidStateError, NotFoundError } from "@/lib/core";
import { createBrand } from "@/lib/identity";
import { requirePrincipal } from "@/lib/session";
import { briefChangesFromForm, briefEditView, memberCtx } from "@/lib/surfaces";
import { approvals, runner, runtime } from "@/lib/system";

export type FormState = { error: string | null };

export async function createBrandAction(_: FormState, form: FormData): Promise<FormState> {
  const { userId } = await requirePrincipal("/brands/new");
  const name = String(form.get("name") ?? "").trim();
  if (!name) return { error: "Give your brand a name." };
  if (name.length > 100) return { error: "Keep the name under 100 characters." };
  const businessId = String(form.get("businessId") ?? "") || undefined;
  let brand: { id: string };
  try {
    brand = await createBrand(userId, { name, businessId });
  } catch (err) {
    if (err instanceof ForbiddenError) return { error: "You can't add brands to that business." };
    throw err;
  }
  redirect(`/brands/${brand.id}`);
}

async function ctxFor(brandId: string) {
  const { userId } = await requirePrincipal(`/brands/${brandId}`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) throw new NotFoundError("Brand not found");
  return ctx;
}

/** Sends a chat message: starts a run in the worker and, for a new chat, moves the page to it. */
export async function sendMessage(_: FormState, form: FormData): Promise<FormState> {
  if (!chatEnabled()) return { error: "Chat is turned off." };
  const brandId = String(form.get("brandId") ?? "");
  const ctx = await ctxFor(brandId);
  const message = String(form.get("message") ?? "").trim();
  const agentId = String(form.get("agentId") ?? "");
  const conversationId = String(form.get("conversationId") ?? "") || undefined;
  if (!message) return { error: "Write a message first." };
  if (message.length > 8000) return { error: "That message is too long (8,000 characters at most)." };
  let started: { conversationId: string };
  try {
    started = await runtime.startRun({ agentId, message, conversationId }, ctx);
  } catch (err) {
    if (err instanceof InvalidStateError || err instanceof NotFoundError) return { error: err.message };
    console.error("[web] couldn't start a run", err);
    return { error: "Couldn't reach the agent. Is the worker running? Try again in a moment." };
  }
  if (started.conversationId !== conversationId) redirect(`/brands/${brandId}/chat?c=${started.conversationId}`);
  refresh();
  return { error: null };
}

export async function decideApproval(_: FormState, form: FormData): Promise<FormState> {
  const brandId = String(form.get("brandId") ?? "");
  const ctx = await ctxFor(brandId);
  const approvalId = String(form.get("approvalId") ?? "");
  const decision = form.get("decision") === "approved" ? "approved" : "rejected";
  // A batch card sends the items still ticked; all of them is the same as approving the whole request.
  const batch = Number(form.get("batch") ?? 0);
  const only = batch > 1 ? form.getAll("only").map(Number) : undefined;
  if (decision === "approved" && only && only.length === 0) return { error: "Tick at least one item to approve, or reject the request." };
  try {
    await approvals.decide(approvalId, decision, ctx, undefined, only && only.length < batch ? { only } : undefined);
  } catch (err) {
    if (err instanceof InvalidStateError || err instanceof NotFoundError) return { error: err.message };
    if (err instanceof ForbiddenError) return { error: "Only the brand's owner can decide this." };
    throw err;
  }
  refresh();
  return { error: null };
}

export type BriefFormState = { error: string | null; notice: string | null };

/**
 * Saves the person's own brief edit. It goes through the runner like any write, so hard rules, the audit trail and
 * Activity apply; policy lets the owner save directly and sends everyone else's edits to them for approval.
 */
export async function saveBrief(_: BriefFormState, form: FormData): Promise<BriefFormState> {
  const brandId = String(form.get("brandId") ?? "");
  const ctx = await ctxFor(brandId);
  const baseVersion = Number(form.get("baseVersion"));
  const view = await briefEditView(ctx);
  const fields = briefChangesFromForm(form, view.fields);
  if (!Object.keys(fields).length) return { error: null, notice: "Nothing changed." };
  const note = String(form.get("note") ?? "").trim().slice(0, 500);

  // The same edit, by the same person, against the same version, is one action: a double submit can't save twice.
  const key = createHash("sha256").update(JSON.stringify([ctx.principalId, baseVersion, fields])).digest("hex").slice(0, 32);
  const input = { fields, ...(baseVersion > 0 && { baseVersion }), ...(note && { reason: note }) };
  const out = await runner.run("update_brief", input, ctx, { idempotencyKey: `brief-edit:${key}` });

  switch (out.status) {
    case "done": {
      const { version } = out.output as { version: number };
      refresh();
      return { error: null, notice: `Saved. The brief is now version ${version}.` };
    }
    case "pending_approval":
      refresh();
      return { error: null, notice: "Sent to the owner for approval. Nothing has changed yet." };
    case "blocked":
      return { error: `Not saved. ${out.reasons.join(". ")}.`, notice: null };
    case "failed":
      return {
        error: /changed since version/.test(out.error)
          ? "Someone changed the brief while you were editing. Copy your changes, reload the page, and apply them again."
          : `Not saved: ${out.error}`,
        notice: null,
      };
    case "denied":
      return { error: out.reason === "invalid_input" ? `Not saved: ${out.message}` : "You can't edit this brief.", notice: null };
  }
}
