"use server";

import { randomUUID } from "node:crypto";
import { refresh } from "next/cache";
import type { ToolOutcome } from "@/lib/contracts";
import { NotFoundError } from "@/lib/core";
import { requirePrincipal } from "@/lib/session";
import { memberCtx } from "@/lib/surfaces";
import { runner } from "@/lib/system";

/** The My memory and Tasks pages: each form becomes one runner.run(...), like every other change. */

export type PersonalFormState = { error: string | null; notice: string | null; ok?: number };

const str = (form: FormData, k: string) => String(form.get(k) ?? "").trim();

async function ctxFor(form: FormData, page: string) {
  const brandId = str(form, "brandId");
  const { userId } = await requirePrincipal(`/brands/${brandId}/${page}`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) throw new NotFoundError("Brand not found");
  return ctx;
}

function result(out: ToolOutcome, done: (output: Record<string, unknown>) => string, waiting = "Sent to the owner to approve."): PersonalFormState {
  switch (out.status) {
    case "done":
      refresh();
      return { error: null, notice: done(out.output as Record<string, unknown>), ok: Date.now() };
    case "pending_approval":
      refresh();
      return { error: null, notice: waiting, ok: Date.now() };
    case "blocked":
      return { error: `Not done. ${out.reasons.join(". ")}.`, notice: null };
    case "failed":
      return { error: out.error, notice: null };
    case "denied":
      return { error: out.message, notice: null };
  }
}

export async function memoryAction(_: PersonalFormState, form: FormData): Promise<PersonalFormState> {
  const ctx = await ctxFor(form, "memory");
  const key = { idempotencyKey: str(form, "key") || randomUUID() };
  const memoryId = str(form, "memoryId");
  switch (str(form, "op")) {
    case "save": {
      const text = str(form, "text");
      if (!text) return { error: "Write the note first.", notice: null };
      return result(await runner.run("remember", { text, ...(str(form, "title") ? { title: str(form, "title") } : {}) }, ctx, key), () => "Saved. Only you can see it.");
    }
    case "edit": {
      const text = str(form, "text");
      if (!text) return { error: "A note can't be empty. To remove it, use Forget.", notice: null };
      return result(await runner.run("update_memory", { memoryId, text, title: str(form, "title") || null }, ctx, key), () => "Saved.");
    }
    case "forget":
      return result(await runner.run("forget", { memoryId }, ctx, key), () => "Forgotten.");
    case "share": {
      const title = str(form, "title");
      const text = str(form, "text");
      if (!title || !text) return { error: "Give it a title and some text.", notice: null };
      const visibility = str(form, "visibility") === "restricted" ? "restricted" : "brand";
      return result(
        await runner.run("promote_memory", { memoryId, title, text, visibility }, ctx, key),
        (o) => `Shared with the brand as “${o.title}”.`,
        "Sent to the owner. Once they approve it, it's in the brand's knowledge; your note stays here either way.",
      );
    }
    default:
      return { error: "Unknown change.", notice: null };
  }
}

export async function taskAction(_: PersonalFormState, form: FormData): Promise<PersonalFormState> {
  const ctx = await ctxFor(form, "tasks");
  const key = { idempotencyKey: str(form, "key") || randomUUID() };
  const taskId = str(form, "taskId");
  const dueOn = str(form, "dueOn");
  switch (str(form, "op")) {
    case "create": {
      const title = str(form, "title");
      if (!title) return { error: "Say what needs doing.", notice: null };
      const assigneeId = str(form, "assigneeId") || ctx.principalId;
      const task = {
        title,
        ...(str(form, "notes") ? { notes: str(form, "notes") } : {}),
        ...(dueOn ? { dueOn } : {}),
        ...(str(form, "parentId") ? { parentId: str(form, "parentId") } : {}),
        ...(str(form, "laneKey") ? { laneKey: str(form, "laneKey") } : {}),
      };
      if (assigneeId === ctx.principalId) return result(await runner.run("add_task", task, ctx, key), () => "Added to your list.");
      return result(await runner.run("assign_task", { ...task, assigneeId }, ctx, key), (o) => `Given to ${(o.assignee as { name: string }).name}.`, "Sent to the owner to approve before it goes on their list.");
    }
    case "status": {
      const status = str(form, "status");
      return result(await runner.run("update_task", { taskId, status }, ctx, key), (o) =>
        !o.changed ? "Nothing changed." : status === "done" ? "Done." : status === "cancelled" ? "Cancelled." : "Reopened.",
      );
    }
    case "edit": {
      const title = str(form, "title");
      if (!title) return { error: "A task needs a title.", notice: null };
      const baseVersion = Number(str(form, "baseVersion")) || undefined;
      return result(await runner.run("update_task", { taskId, title, notes: str(form, "notes"), dueOn: dueOn || null, baseVersion }, ctx, key), (o) => (o.changed ? "Saved." : "Nothing changed."));
    }
    case "claim":
      return result(await runner.run("claim_lane", { laneKey: str(form, "laneKey") }, ctx, key), (o) => `The ${o.title} lane is yours.`);
    case "release":
      return result(await runner.run("release_lane", { laneKey: str(form, "laneKey") }, ctx, key), (o) => `The ${o.title} lane is free.`);
    case "add_lane": {
      const title = str(form, "title");
      if (!title) return { error: "Give the lane a name.", notice: null };
      return result(await runner.run("add_lane", { title }, ctx, key), (o) => `Added the ${o.title} lane.`);
    }
    case "rename_lane": {
      const title = str(form, "title");
      if (!title) return { error: "Give the lane a name.", notice: null };
      return result(await runner.run("rename_lane", { laneKey: str(form, "laneKey"), title }, ctx, key), (o) =>
        o.changed ? `${o.from} is now ${o.title}.` : "Nothing changed.",
      );
    }
    case "remove_lane":
      return result(await runner.run("remove_lane", { laneKey: str(form, "laneKey") }, ctx, key), (o) =>
        o.tasksUnlaned ? `Removed the ${o.title} lane. Its ${o.tasksUnlaned} tasks stay, outside any lane.` : `Removed the ${o.title} lane.`,
      );
    default:
      return { error: "Unknown change.", notice: null };
  }
}

/** The Ideas page: shortlist, share with the team or make private, delete. Each only on the person's own brainstorms. */
export async function ideasAction(_: PersonalFormState, form: FormData): Promise<PersonalFormState> {
  const ctx = await ctxFor(form, "ideas");
  const key = { idempotencyKey: str(form, "key") || randomUUID() };
  const brainstormId = str(form, "brainstormId");
  switch (str(form, "op")) {
    case "shortlist":
    case "unshortlist":
      return result(await runner.run("shortlist_idea", { ideaIds: [str(form, "ideaId")], on: str(form, "op") === "shortlist" }, ctx, key), () => "");
    case "share":
      return result(await runner.run("share_brainstorm", { brainstormId, shared: true }, ctx, key), () => "Shared with the team.");
    case "unshare":
      return result(await runner.run("share_brainstorm", { brainstormId, shared: false }, ctx, key), () => "Private again.");
    case "delete":
      return result(await runner.run("delete_brainstorm", { brainstormId }, ctx, key), () => "Deleted.");
    default:
      return { error: "Unknown change.", notice: null };
  }
}

/** The Copy page: share with the team or make private, delete. Each only on the person's own drafts. */
export async function draftAction(_: PersonalFormState, form: FormData): Promise<PersonalFormState> {
  const ctx = await ctxFor(form, "copy");
  const key = { idempotencyKey: str(form, "key") || randomUUID() };
  const draftId = str(form, "draftId");
  switch (str(form, "op")) {
    case "share":
      return result(await runner.run("share_draft", { draftId, shared: true }, ctx, key), () => "Shared with the team.");
    case "unshare":
      return result(await runner.run("share_draft", { draftId, shared: false }, ctx, key), () => "Private again.");
    case "delete":
      return result(await runner.run("delete_draft", { draftId }, ctx, key), () => "Deleted.");
    default:
      return { error: "Unknown change.", notice: null };
  }
}

/** The Personas page: share with the team or make private, delete. Each only on the person's own personas. */
export async function personaAction(_: PersonalFormState, form: FormData): Promise<PersonalFormState> {
  const ctx = await ctxFor(form, "personas");
  const key = { idempotencyKey: str(form, "key") || randomUUID() };
  const personaId = str(form, "personaId");
  switch (str(form, "op")) {
    case "share":
      return result(await runner.run("share_persona", { personaId, shared: true }, ctx, key), () => "Shared with the team.");
    case "unshare":
      return result(await runner.run("share_persona", { personaId, shared: false }, ctx, key), () => "Private again.");
    case "delete":
      return result(await runner.run("delete_persona", { personaId }, ctx, key), () => "Deleted.");
    default:
      return { error: "Unknown change.", notice: null };
  }
}

/** The Interviews page: share with the team or make private, delete. Each only on the person's own interviews. */
export async function interviewAction(_: PersonalFormState, form: FormData): Promise<PersonalFormState> {
  const ctx = await ctxFor(form, "interviews");
  const key = { idempotencyKey: str(form, "key") || randomUUID() };
  const interviewId = str(form, "interviewId");
  switch (str(form, "op")) {
    case "share":
      return result(await runner.run("share_interview", { interviewId, shared: true }, ctx, key), () => "Shared with the team.");
    case "unshare":
      return result(await runner.run("share_interview", { interviewId, shared: false }, ctx, key), () => "Private again.");
    case "delete":
      return result(await runner.run("delete_interview", { interviewId }, ctx, key), () => "Deleted.");
    default:
      return { error: "Unknown change.", notice: null };
  }
}

/** The Prices page: share with the team or make private, delete. Each only on the person's own plans. */
export async function planAction(_: PersonalFormState, form: FormData): Promise<PersonalFormState> {
  const ctx = await ctxFor(form, "prices");
  const key = { idempotencyKey: str(form, "key") || randomUUID() };
  const planId = str(form, "planId");
  switch (str(form, "op")) {
    case "share":
      return result(await runner.run("share_price_plan", { planId, shared: true }, ctx, key), () => "Shared with the team.");
    case "unshare":
      return result(await runner.run("share_price_plan", { planId, shared: false }, ctx, key), () => "Private again.");
    case "delete":
      return result(await runner.run("delete_price_plan", { planId }, ctx, key), () => "Deleted.");
    default:
      return { error: "Unknown change.", notice: null };
  }
}
