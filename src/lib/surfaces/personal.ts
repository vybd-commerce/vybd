import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import type { ApprovalItem, Ctx } from "@/lib/contracts";
import { withBrand } from "@/lib/core";
import { teamMembers } from "@/lib/identity";
import { approvalSettings } from "@/lib/policy";
import { getMemory, listLanes, listTasks, recallMemory, subtasksOf, teammateName, type TaskList, type TaskStatus } from "@/lib/personal";
import type { SettingCard } from "./settings";

/** M4's pages: the person's own memory and their tasks. Both show only what is the viewer's own (row-level security). */

const scope = (ctx: Ctx) => ({ brandId: ctx.brandId, userId: ctx.principalId });

export async function memoryView(ctx: Ctx, opts: { query?: string; page?: number } = {}) {
  const perPage = 30;
  const page = Math.max(1, opts.page ?? 1);
  return withBrand(scope(ctx), async (tx) => {
    const { total, notes } = await recallMemory(tx, ctx, { query: opts.query, limit: perPage, offset: (page - 1) * perPage });
    const shared = notes.map((n) => n.promotedItemId).filter((x): x is string => !!x);
    const items = shared.length
      ? await tx.select({ id: schema.knowledgeItems.id, title: schema.knowledgeItems.title }).from(schema.knowledgeItems).where(and(eq(schema.knowledgeItems.brandId, ctx.brandId), inArray(schema.knowledgeItems.id, shared)))
      : [];
    const titles = new Map(items.map((i) => [i.id, i.title]));
    // A share waiting for the owner: the person's own pending promote_memory requests, by note.
    const waiting = await tx
      .select({ input: schema.actions.input })
      .from(schema.actions)
      .where(and(eq(schema.actions.brandId, ctx.brandId), eq(schema.actions.principalId, ctx.principalId), eq(schema.actions.tool, "promote_memory"), eq(schema.actions.status, "pending_approval")))
      .orderBy(desc(schema.actions.createdAt));
    const waitingFor = new Set(waiting.map((w) => String((w.input as Record<string, unknown>).memoryId)));
    return {
      query: opts.query ?? "",
      total,
      page,
      pages: Math.max(1, Math.ceil(total / perPage)),
      notes: notes.map((n) => ({
        ...n,
        sharedAs: n.promotedItemId ? { id: n.promotedItemId, title: titles.get(n.promotedItemId) ?? null } : null,
        shareWaiting: waitingFor.has(n.id),
      })),
    };
  });
}

export async function memoryNoteView(ctx: Ctx, id: string) {
  return withBrand(scope(ctx), (tx) => getMemory(tx, ctx, id).catch(() => null));
}

export async function tasksView(ctx: Ctx, opts: { list?: TaskList; status?: TaskStatus | "any"; laneKey?: string } = {}) {
  return withBrand(scope(ctx), async (tx) => {
    const list = opts.list ?? "mine";
    const status = opts.status ?? "open";
    const lanes = await listLanes(tx, ctx);
    const laneKey = lanes.some((l) => l.key === opts.laneKey) ? opts.laneKey : undefined;
    const { total, tasks } = await listTasks(tx, ctx, { list, status, laneKey, limit: 200 });
    const handedOn = await subtasksOf(tx, ctx, tasks.map((t) => t.id));
    const team = (await teamMembers(tx, ctx.brandId)).map((m) => ({ userId: m.userId, name: m.name || m.email || "Someone", you: m.userId === ctx.principalId }));
    // What giving someone a task does here, by the owner's setting (a person on the web; Claude always asks).
    const delegate = (await approvalSettings(tx, ctx.brandId)).find((x) => x.actionClass === "delegate")?.mode ?? "auto";
    const delegateNote =
      delegate === "block"
        ? "The owner has switched off giving tasks to others, so this won't go through."
        : delegate === "ask"
          ? "The owner approves tasks given to others before they reach that person's list."
          : null;
    const canFree = ctx.role === "owner" || ctx.role === "admin";
    return { me: ctx.principalId, list, status, laneKey: laneKey ?? null, lanes, canFree, total, tasks, handedOn, team, delegateNote };
  });
}

/** The approvals card for a task given from a connected AI app: who gets what. */
export async function taskCardOf(tx: Tx, ctx: Ctx, i: Pick<ApprovalItem, "tool" | "input">): Promise<SettingCard | null> {
  if (i.tool !== "assign_task") return null;
  const input = i.input as { assigneeId?: string; title?: string; notes?: string; dueOn?: string; parentId?: string; laneKey?: string };
  const who = (await teammateName(tx, ctx.brandId, input.assigneeId ?? "")) ?? "someone not on the team";
  const changes: SettingCard["changes"] = [{ label: "Task", from: null, to: input.title ?? "" }];
  if (input.notes) changes.push({ label: "Notes", from: null, to: input.notes.length > 400 ? `${input.notes.slice(0, 400)}…` : input.notes });
  if (input.dueOn) changes.push({ label: "Due", from: null, to: input.dueOn });
  if (input.laneKey) changes.push({ label: "Lane", from: null, to: input.laneKey });
  if (input.parentId) changes.push({ label: "Handed on from", from: null, to: "a task the requester is on" });
  return { kind: "setting", name: `Give ${who} a task`, changes, lessProtection: null };
}
