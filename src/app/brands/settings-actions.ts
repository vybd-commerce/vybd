"use server";

import { createHash } from "node:crypto";
import { refresh } from "next/cache";
import type { ActionClass, Verdict } from "@/lib/contracts";
import { NotFoundError } from "@/lib/core";
import { roleCan } from "@/lib/identity";
import { requirePrincipal } from "@/lib/session";
import { memberCtx } from "@/lib/surfaces";
import { runner } from "@/lib/system";

export type SettingFormState = { error: string | null; notice: string | null };

const str = (form: FormData, k: string) => String(form.get(k) ?? "").trim();

/** One kind of action's setting, from the Approvals settings page. Only the owner; it applies at once (and is audited). */
export async function saveSettingAction(_: SettingFormState, form: FormData): Promise<SettingFormState> {
  const brandId = str(form, "brandId");
  const { userId } = await requirePrincipal(`/brands/${brandId}/approvals/settings`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) throw new NotFoundError("Brand not found");
  if (!roleCan(ctx.role, "edit_policy")) return { error: "Only the owner changes what needs approval.", notice: null };
  const rawLimit = str(form, "limit");
  if (rawLimit && !/^\d{1,6}$/.test(rawLimit)) return { error: "The limit is a whole number of credits.", notice: null };
  const input = {
    actionClass: str(form, "actionClass") as ActionClass,
    mode: str(form, "mode") as Verdict,
    limit: rawLimit === "" ? null : Number(rawLimit),
    baseVersion: Number(form.get("baseVersion")),
  };
  const key = createHash("sha256").update(JSON.stringify([ctx.principalId, input])).digest("hex").slice(0, 32);
  const out = await runner.run("set_approval_setting", input, ctx, { idempotencyKey: `setting:${key}` });
  switch (out.status) {
    case "done":
      refresh();
      return { error: null, notice: (out.output as { changed: boolean }).changed ? "Saved. It applies to the next request." : "Nothing changed." };
    case "pending_approval":
      refresh();
      return { error: null, notice: "Sent for approval." };
    case "blocked":
      return { error: `Not saved. ${out.reasons.join(". ")}.`, notice: null };
    case "failed":
      return { error: /changed since/.test(out.error) ? "This setting changed while you were looking. Reload the page and set it again." : `Not saved: ${out.error}`, notice: null };
    case "denied":
      return { error: `Not saved: ${out.message}`, notice: null };
  }
}

/** Who gives research its second look, from the Approvals settings page. Only the owner; it applies at once (and is audited). */
export async function saveResearchReviewersAction(_: SettingFormState, form: FormData): Promise<SettingFormState> {
  const brandId = str(form, "brandId");
  const { userId } = await requirePrincipal(`/brands/${brandId}/approvals/settings`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) throw new NotFoundError("Brand not found");
  if (ctx.role !== "owner") return { error: "Only the owner names research reviewers.", notice: null };
  const userIds = form.getAll("reviewer").map(String).sort();
  const key = createHash("sha256").update(JSON.stringify([ctx.principalId, userIds, Math.floor(Date.now() / 10_000)])).digest("hex").slice(0, 32);
  const out = await runner.run("set_research_reviewers", { userIds }, ctx, { idempotencyKey: `reviewers:${key}` });
  switch (out.status) {
    case "done": {
      refresh();
      const { changed, reviewers } = out.output as { changed: boolean; reviewers: number };
      if (!changed) return { error: null, notice: "Nothing changed." };
      return { error: null, notice: reviewers ? "Saved. New research requests go to them first." : "Saved. Anyone on the team can review research." };
    }
    case "pending_approval":
      refresh();
      return { error: null, notice: "Sent for approval." };
    case "blocked":
      return { error: `Not saved. ${out.reasons.join(". ")}.`, notice: null };
    case "failed":
      return { error: `Not saved: ${out.error}`, notice: null };
    case "denied":
      return { error: `Not saved: ${out.message}`, notice: null };
  }
}
