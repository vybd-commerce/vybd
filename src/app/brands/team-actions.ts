"use server";

import { randomUUID } from "node:crypto";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import type { ToolOutcome } from "@/lib/contracts";
import { NotFoundError } from "@/lib/core";
import { acceptInvite } from "@/lib/identity";
import { requirePrincipal } from "@/lib/session";
import { memberCtx } from "@/lib/surfaces";
import { runner } from "@/lib/system";

export type TeamFormState = { error: string | null; notice: string | null };

const str = (form: FormData, k: string) => String(form.get(k) ?? "").trim();

async function ctxFor(form: FormData) {
  const brandId = str(form, "brandId");
  const { userId } = await requirePrincipal(`/brands/${brandId}/team`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) throw new NotFoundError("Brand not found");
  return ctx;
}

function result(out: ToolOutcome, done: (output: Record<string, unknown>) => string): TeamFormState {
  switch (out.status) {
    case "done":
      refresh();
      return { error: null, notice: done(out.output as Record<string, unknown>) };
    case "pending_approval":
      refresh();
      return { error: null, notice: "Sent to the owner to approve." };
    case "blocked":
      return { error: `Not done. ${out.reasons.join(". ")}.`, notice: null };
    case "failed":
      return { error: out.error, notice: null };
    case "denied":
      return { error: out.reason === "role" ? "Only the owner and admins manage the team." : out.message, notice: null };
  }
}

/** Invite by email, from the Team page. The owner's invite is sent at once; an admin's goes to the owner first. */
export async function inviteAction(_: TeamFormState, form: FormData): Promise<TeamFormState> {
  const ctx = await ctxFor(form);
  const email = str(form, "email");
  if (!email) return { error: "Enter their email address.", notice: null };
  const out = await runner.run("invite_member", { email, role: str(form, "role") || "member" }, ctx, { idempotencyKey: randomUUID() });
  return result(out, (o) => `${o.resent ? "A fresh invite was sent" : "Invite sent"} to ${o.email}.`);
}

/** Create the shared link, or replace it so the old one stops working. The page then shows the link. */
export async function inviteLinkAction(_: TeamFormState, form: FormData): Promise<TeamFormState> {
  const ctx = await ctxFor(form);
  const reset = str(form, "reset") === "1";
  const out = await runner.run("create_invite_link", { reset }, ctx, { idempotencyKey: randomUUID() });
  return result(out, () => (reset ? "New link ready. The old one no longer works." : "Link ready to share."));
}

/** Change a role, remove someone, or cancel an invite. */
export async function teamChangeAction(_: TeamFormState, form: FormData): Promise<TeamFormState> {
  const ctx = await ctxFor(form);
  const op = str(form, "op");
  const key = { idempotencyKey: randomUUID() };
  switch (op) {
    case "role":
      return result(await runner.run("change_member_role", { userId: str(form, "userId"), role: str(form, "role") }, ctx, key), (o) =>
        o.changed ? `${o.name} is now ${o.role === "admin" ? "an admin" : "a member"}.` : "Nothing changed.",
      );
    case "remove":
      return result(await runner.run("remove_member", { userId: str(form, "userId") }, ctx, key), (o) =>
        `${o.name} is off the team.${Number(o.closedRequests) ? ` ${o.closedRequests} request${Number(o.closedRequests) === 1 ? "" : "s"} of theirs waiting for approval ${Number(o.closedRequests) === 1 ? "was" : "were"} closed.` : ""}`,
      );
    case "revoke":
      return result(await runner.run("revoke_invite", { inviteId: str(form, "inviteId") }, ctx, key), (o) => `The invite to ${o.email} is cancelled.`);
    default:
      return { error: "Unknown change.", notice: null };
  }
}

export type JoinState = { status: string | null };

/** Join from an invite link: a button press, never the page load (mail scanners open links). */
export async function joinAction(_: JoinState, form: FormData): Promise<JoinState> {
  const token = str(form, "token");
  const { userId } = await requirePrincipal(`/invite/${token}`);
  const { brandId, status } = await acceptInvite(token, userId);
  if (status === "already_member" && brandId) redirect(`/brands/${brandId}`);
  // New to the team: the next thing to do is connect their own AI.
  if (status === "joined" && brandId) redirect(`/connect?joined=${brandId}`);
  return { status };
}
