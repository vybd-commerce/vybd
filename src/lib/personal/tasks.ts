import "server-only";
import { aliasedTable, and, asc, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import { MAX_DELEGATION_DEPTH, type ActorKind, type Ctx } from "@/lib/contracts";
import { InvalidStateError, NotFoundError } from "@/lib/core";
import { laneByKey } from "./lanes";

/**
 * M4: tasks. Each task is on one person's list (the assignee) and was given by someone (the creator), often the
 * same person. Row-level security shows a task only to those two (migration 0021). A task handed on from another
 * keeps a link to it; `depth` counts how many times work was handed to someone else along that chain, and stops
 * at MAX_DELEGATION_DEPTH so work can't bounce around for ever.
 */

export const TASK_STATUSES = ["open", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_LISTS = ["mine", "given", "all"] as const;
export type TaskList = (typeof TASK_LISTS)[number];

export interface TaskRow {
  id: string;
  title: string;
  notes: string;
  status: TaskStatus;
  dueOn: string | null;
  depth: number;
  version: number;
  createdVia: ActorKind;
  createdAt: Date;
  updatedAt: Date;
  doneAt: Date | null;
  parentId: string | null;
  lane: { key: string; title: string } | null;
  createdBy: { id: string | null; name: string };
  assignee: { id: string | null; name: string };
}

const giver = aliasedTable(schema.users, "giver");
const doer = aliasedTable(schema.users, "doer");
const nameOf = (u: typeof giver) => sql<string | null>`coalesce(${u.name}, ${u.email})`;

const t = schema.tasks;
const select = {
  id: t.id,
  title: t.title,
  notes: t.notes,
  status: t.status,
  dueOn: t.dueOn,
  depth: t.depth,
  version: t.version,
  createdVia: t.createdVia,
  createdAt: t.createdAt,
  updatedAt: t.updatedAt,
  doneAt: t.doneAt,
  parentId: t.parentId,
  laneKey: schema.lanes.key,
  laneTitle: schema.lanes.title,
  createdById: t.createdBy,
  createdByName: nameOf(giver),
  assigneeId: t.assigneeId,
  assigneeName: nameOf(doer),
};

type Raw = { [K in keyof typeof select]: unknown } & Record<string, unknown>;
function shape(r: Raw): TaskRow {
  return {
    id: r.id as string,
    title: r.title as string,
    notes: r.notes as string,
    status: r.status as TaskStatus,
    dueOn: r.dueOn as string | null,
    depth: r.depth as number,
    version: r.version as number,
    createdVia: r.createdVia as ActorKind,
    createdAt: r.createdAt as Date,
    updatedAt: r.updatedAt as Date,
    doneAt: r.doneAt as Date | null,
    parentId: r.parentId as string | null,
    lane: r.laneKey ? { key: r.laneKey as string, title: r.laneTitle as string } : null,
    createdBy: { id: r.createdById as string | null, name: (r.createdByName as string | null) ?? "Someone who left" },
    assignee: { id: r.assigneeId as string | null, name: (r.assigneeName as string | null) ?? "Someone who left" },
  };
}

function query(tx: Tx, where: SQL | undefined) {
  return tx
    .select(select)
    .from(t)
    .leftJoin(giver, eq(giver.id, t.createdBy))
    .leftJoin(doer, eq(doer.id, t.assigneeId))
    .leftJoin(schema.lanes, eq(schema.lanes.id, t.laneId))
    .where(where);
}

/** The member's display name, or null when they aren't on this brand's team. */
export async function teammateName(tx: Tx, brandId: string, userId: string): Promise<string | null> {
  const [m] = await tx
    .select({ name: sql<string>`coalesce(${schema.users.name}, ${schema.users.email}, 'Someone')` })
    .from(schema.members)
    .innerJoin(schema.users, eq(schema.users.id, schema.members.userId))
    .where(and(eq(schema.members.brandId, brandId), eq(schema.members.userId, userId)));
  return m?.name ?? null;
}

export async function getTask(tx: Tx, ctx: Pick<Ctx, "brandId">, id: string): Promise<TaskRow> {
  const [row] = await query(tx, and(eq(t.brandId, ctx.brandId), eq(t.id, id)));
  if (!row) throw new NotFoundError("Task not found");
  return shape(row);
}

export interface NewTask {
  title: string;
  notes?: string;
  dueOn?: string | null;
  /** Who does it. Default: the person making it. */
  assigneeId?: string;
  /** The task this one is handed on from, or is a part of. */
  parentId?: string;
  /** The lane it belongs to, by key. Default: the lane of the task it's handed on from, if any. */
  laneKey?: string;
}

/** Hand-offs so far plus this one: giving work to someone else counts, putting it on your own list doesn't. */
export function depthFor(parentDepth: number | null, toSomeoneElse: boolean) {
  return (parentDepth ?? 0) + (toSomeoneElse ? 1 : 0);
}

export async function createTask(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId" | "actor">, task: NewTask) {
  const title = task.title.trim();
  if (!title) throw new InvalidStateError("A task needs a title");
  const assigneeId = task.assigneeId ?? ctx.principalId;
  const assigneeName = await teammateName(tx, ctx.brandId, assigneeId);
  if (!assigneeName) throw new NotFoundError("That person isn't on this brand's team. Use list_team for their id.");
  const parent = task.parentId ? await getTask(tx, ctx, task.parentId) : null;
  if (parent && parent.status !== "open") throw new InvalidStateError(`"${parent.title}" is ${parent.status}; hand on work from an open task.`);
  const depth = depthFor(parent?.depth ?? null, assigneeId !== ctx.principalId);
  const lane = task.laneKey ? await laneByKey(tx, ctx, task.laneKey) : null;
  if (depth > MAX_DELEGATION_DEPTH) {
    throw new InvalidStateError(`This work has already been handed on ${MAX_DELEGATION_DEPTH} times, the most allowed. Do it yourself, or ask whoever gave it to you.`);
  }
  const [row] = await tx
    .insert(t)
    .values({
      brandId: ctx.brandId,
      title,
      notes: task.notes?.trim() ?? "",
      dueOn: task.dueOn ?? null,
      createdBy: ctx.principalId,
      assigneeId,
      createdVia: ctx.actor.kind === "person" ? "person" : "agent",
      parentId: parent?.id ?? null,
      laneId: lane?.id ?? (parent ? sql`(select lane_id from tasks where id = ${parent.id})` : null),
      depth,
    })
    .returning({ id: t.id });
  return { taskId: row.id, title, assignee: { id: assigneeId, name: assigneeName }, depth };
}

export interface TaskChange {
  title?: string;
  notes?: string;
  dueOn?: string | null;
  status?: TaskStatus;
  /** Move it to a lane, by key; null takes it out of its lane. */
  laneKey?: string | null;
  /** The version read; a change made against an older one is refused. */
  baseVersion?: number;
}

export async function updateTask(tx: Tx, ctx: Pick<Ctx, "brandId">, id: string, change: TaskChange) {
  const [cur] = await tx.select().from(t).where(and(eq(t.brandId, ctx.brandId), eq(t.id, id))).for("update");
  if (!cur) throw new NotFoundError("Task not found");
  if (change.baseVersion !== undefined && change.baseVersion !== cur.version) {
    throw new InvalidStateError(`The task changed since you read it (now version ${cur.version}). Read it again first.`);
  }
  const set: Partial<typeof t.$inferInsert> = {};
  if (change.title !== undefined && change.title.trim() && change.title.trim() !== cur.title) set.title = change.title.trim();
  if (change.notes !== undefined && change.notes.trim() !== cur.notes) set.notes = change.notes.trim();
  if (change.dueOn !== undefined && (change.dueOn ?? null) !== cur.dueOn) set.dueOn = change.dueOn ?? null;
  if (change.laneKey !== undefined) {
    const laneId = change.laneKey === null ? null : (await laneByKey(tx, ctx, change.laneKey)).id;
    if (laneId !== cur.laneId) set.laneId = laneId;
  }
  if (change.status !== undefined && change.status !== cur.status) {
    set.status = change.status;
    set.doneAt = change.status === "done" ? new Date() : null;
  }
  if (!Object.keys(set).length) return { taskId: id, title: cur.title, status: cur.status, version: cur.version, changed: false };
  const version = cur.version + 1;
  await tx
    .update(t)
    .set({ ...set, version, updatedAt: new Date() })
    .where(eq(t.id, id));
  return { taskId: id, title: set.title ?? cur.title, status: set.status ?? cur.status, version, changed: true };
}

/**
 * The caller's tasks: on their list (mine), given by them to others (given), or both (all). Open tasks come
 * first, soonest due first.
 */
export async function listTasks(
  tx: Tx,
  ctx: Pick<Ctx, "brandId" | "principalId">,
  opts: { list?: TaskList; status?: TaskStatus | "any"; laneKey?: string; limit?: number; offset?: number } = {},
) {
  const me = ctx.principalId;
  const list = opts.list ?? "mine";
  const who =
    list === "mine"
      ? eq(t.assigneeId, me)
      : list === "given"
        ? and(eq(t.createdBy, me), sql`${t.assigneeId} is distinct from ${me}`)
        : or(eq(t.assigneeId, me), eq(t.createdBy, me));
  const status = opts.status ?? "open";
  const lane = opts.laneKey ? await laneByKey(tx, ctx, opts.laneKey) : null;
  const where = and(eq(t.brandId, ctx.brandId), who, status === "any" ? undefined : eq(t.status, status), lane ? eq(t.laneId, lane.id) : undefined);
  const rows = await query(tx, where)
    .orderBy(
      sql`case ${t.status} when 'open' then 0 when 'done' then 1 else 2 end`,
      sql`${t.dueOn} asc nulls last`,
      desc(t.createdAt),
    )
    .limit(Math.min(Math.max(opts.limit ?? 50, 1), 200))
    .offset(Math.max(opts.offset ?? 0, 0));
  const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(t).where(where);
  return { total: count.n, tasks: rows.map(shape) };
}

/** Tasks handed on from these ones, that the caller can see. */
export async function subtasksOf(tx: Tx, ctx: Pick<Ctx, "brandId">, ids: string[]) {
  if (!ids.length) return [];
  const rows = await query(tx, and(eq(t.brandId, ctx.brandId), inArray(t.parentId, ids))).orderBy(asc(t.createdAt));
  return rows.map(shape);
}

/** Open tasks on the caller's list, for the sidebar. */
export async function openTaskCount(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId">) {
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(t)
    .where(and(eq(t.brandId, ctx.brandId), eq(t.assigneeId, ctx.principalId), eq(t.status, "open")));
  return r.n;
}
