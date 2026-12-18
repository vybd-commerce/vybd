"use server";

import { createHash } from "node:crypto";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import type { BeliefKind, ToolOutcome } from "@/lib/contracts";
import { NotFoundError } from "@/lib/core";
import { requirePrincipal } from "@/lib/session";
import { memberCtx } from "@/lib/surfaces";
import { runner } from "@/lib/system";

/** The Beliefs pages' writes, through the runner like every change: the owner's apply at once, others' wait. */

export type BeliefFormState = { error: string | null; notice: string | null };

async function ctxFor(brandId: string) {
  const { userId } = await requirePrincipal(`/brands/${brandId}/beliefs`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) throw new NotFoundError("Brand not found");
  return ctx;
}

const str = (form: FormData, k: string) => String(form.get(k) ?? "").trim();
const keyOf = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

function outcome(out: ToolOutcome, saved: string): BeliefFormState {
  switch (out.status) {
    case "done":
      refresh();
      return { error: null, notice: saved };
    case "pending_approval":
      refresh();
      return { error: null, notice: "Sent to the owner for approval. Nothing has changed yet." };
    case "blocked":
      return { error: `Not saved. ${out.reasons.join(". ")}.`, notice: null };
    case "failed":
      return {
        error: /changed since version/.test(out.error)
          ? "Someone changed this belief while you were editing. Copy your words, reload the page, and apply them again."
          : `Not saved: ${out.error}`,
        notice: null,
      };
    case "denied":
      return { error: out.reason === "invalid_input" ? `Not saved: ${out.message}` : "You can't change this brand's beliefs.", notice: null };
  }
}

/** The enforcement the form asks for: none, a price floor, or banned suppliers (one per line). */
function enforceOf(form: FormData, kind: string) {
  const type = str(form, "enforce");
  if (kind !== "rule" || !type || type === "none") return null;
  if (type === "price_floor") return { type: "price_floor" as const, minPrice: str(form, "minPrice") };
  if (type === "banned_words") {
    return {
      type: "banned_words" as const,
      words: str(form, "words")
        .split(/[\n,]/)
        .map((n) => n.trim())
        .filter(Boolean),
    };
  }
  return {
    type: "banned_supplier" as const,
    names: str(form, "names")
      .split(/\n/)
      .map((n) => n.trim())
      .filter(Boolean),
  };
}

export async function saveBeliefAction(_: BeliefFormState, form: FormData): Promise<BeliefFormState> {
  const brandId = str(form, "brandId");
  const ctx = await ctxFor(brandId);
  const kind = str(form, "kind") as BeliefKind;
  const text = str(form, "text");
  if (!text) return { error: "Write the belief in a sentence.", notice: null };
  const enforce = enforceOf(form, kind);
  if (enforce?.type === "price_floor" && !enforce.minPrice) return { error: "Give the lowest price allowed, or choose not to enforce the rule.", notice: null };
  if (enforce?.type === "banned_supplier" && !enforce.names.length) return { error: "Name at least one supplier, one per line.", notice: null };
  if (enforce?.type === "banned_words" && !enforce.words.length) return { error: "List at least one word or phrase.", notice: null };
  const note = str(form, "note").slice(0, 500);
  const beliefId = str(form, "beliefId");
  if (beliefId) {
    const input = { beliefId, baseVersion: Number(form.get("baseVersion")), kind, text, enforce, ...(note && { reason: note }) };
    const out = await runner.run("update_belief", input, ctx, { idempotencyKey: `belief-edit:${keyOf([ctx.principalId, input])}` });
    if (out.status === "done" && !(out.output as { changed: boolean }).changed) return { error: null, notice: "Nothing changed." };
    return outcome(out, "Saved.");
  }
  const input = { kind, text, enforce, ...(note && { reason: note }) };
  const out = await runner.run("add_belief", input, ctx, { idempotencyKey: `belief-add:${keyOf([ctx.principalId, input])}` });
  if (out.status === "done") redirect(`/brands/${brandId}/beliefs?added=${(out.output as { beliefId: string }).beliefId}`);
  return outcome(out, "Added.");
}

/** Turn a belief off (kept with its history, no longer used or enforced) or back on. */
export async function switchBeliefAction(_: BeliefFormState, form: FormData): Promise<BeliefFormState> {
  const brandId = str(form, "brandId");
  const ctx = await ctxFor(brandId);
  const active = str(form, "active") === "true";
  const input = { beliefId: str(form, "beliefId"), baseVersion: Number(form.get("baseVersion")), active, ...(str(form, "note") && { reason: str(form, "note").slice(0, 500) }) };
  const out = await runner.run("update_belief", input, ctx, { idempotencyKey: `belief-switch:${keyOf([ctx.principalId, input])}` });
  return outcome(out, active ? "Turned back on." : "Turned off. It stays in the history below and can be turned back on.");
}
