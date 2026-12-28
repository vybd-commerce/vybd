import Link from "next/link";
import { notFound } from "next/navigation";
import { timeAgo } from "@/components/workspace/format";
import { AddLane, LaneCard, NewTask, TaskActions } from "@/components/workspace/personal";
import { MAX_DELEGATION_DEPTH } from "@/lib/contracts";
import { requirePrincipal } from "@/lib/session";
import { memberCtx, tasksView } from "@/lib/surfaces";

const LISTS = { mine: "On my list", given: "Given to others", all: "Everything I'm on" } as const;
const STATUSES = { open: "Open", done: "Done", any: "All" } as const;
type ListKey = keyof typeof LISTS;
type StatusKey = keyof typeof STATUSES;

const DAY = 86_400_000;
/** "Due today", "Due tomorrow", "Due 3 days ago", or the date. */
function dueText(dueOn: string, open: boolean) {
  const today = new Date(new Date().toISOString().slice(0, 10)).getTime();
  const days = Math.round((new Date(dueOn).getTime() - today) / DAY);
  if (!open || Math.abs(days) > 6) return `Due ${new Date(dueOn).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`;
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  return days > 0 ? `Due in ${days} days` : `Due ${-days} day${days === -1 ? "" : "s"} ago`;
}

export default async function TasksPage({ params, searchParams }: PageProps<"/brands/[brandId]/tasks">) {
  const { brandId } = await params;
  const sp = await searchParams;
  const list: ListKey = typeof sp.list === "string" && sp.list in LISTS ? (sp.list as ListKey) : "mine";
  const status: StatusKey = typeof sp.status === "string" && sp.status in STATUSES ? (sp.status as StatusKey) : "open";
  const { userId } = await requirePrincipal(`/brands/${brandId}/tasks`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await tasksView(ctx, { list, status, laneKey: typeof sp.lane === "string" ? sp.lane : undefined });
  const base = `/brands/${brandId}/tasks`;
  const href = (l: ListKey, s: StatusKey, lane: string | null = view.laneKey) => {
    const qs = new URLSearchParams({ ...(l !== "mine" ? { list: l } : {}), ...(s !== "open" ? { status: s } : {}), ...(lane ? { lane } : {}) }).toString();
    return qs ? `${base}?${qs}` : base;
  };
  const children = new Map<string, typeof view.handedOn>();
  for (const c of view.handedOn) children.set(c.parentId!, [...(children.get(c.parentId!) ?? []), c]);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">Tasks</h1>
        <p className="mt-2 max-w-[560px] text-ink-2">
          What you&rsquo;re doing and what you&rsquo;ve asked others to do. A task is seen only by the person who gave it and the person doing it. Your Claude can add, update and hand on tasks too.
        </p>

        {(view.lanes.length > 0 || view.canFree) && (
          <section className="mt-8" aria-labelledby="lanes-h">
            <div className="flex items-baseline justify-between gap-3">
              <h2 id="lanes-h" className="text-[16px] font-semibold text-ink">
                Lanes
              </h2>
              {view.laneKey && (
                <a href={href(list, status, null)} className="text-[13px] text-ink-2 hover:text-ink">
                  Show every lane
                </a>
              )}
            </div>
            <p className="mt-1 text-[13px] text-ink-3">Who&rsquo;s on what. The team sees each lane&rsquo;s owner and counts; the tasks stay with the people on them.</p>
            <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {view.lanes.map((l) => (
                <LaneCard key={l.key} brandId={brandId} lane={l} canFree={view.canFree} href={href(list, status, view.laneKey === l.key ? null : l.key)} current={view.laneKey === l.key} />
              ))}
            </ul>
            {view.canFree && <AddLane brandId={brandId} />}
          </section>
        )}

        <div className="mt-8">
          <NewTask brandId={brandId} team={view.team} delegateNote={view.delegateNote} lanes={view.lanes} laneKey={view.laneKey} />
        </div>

        <nav className="no-scrollbar mt-8 flex gap-1 overflow-x-auto border-b border-line" aria-label="Which tasks">
          {(Object.keys(LISTS) as ListKey[]).map((l) => (
            <Link
              key={l}
              href={href(l, status)}
              aria-current={l === list ? "page" : undefined}
              className="shrink-0 border-b-2 border-transparent px-2 pb-2 text-[14px] text-ink-2 hover:text-ink aria-[current]:border-ink aria-[current]:font-medium aria-[current]:text-ink"
            >
              {LISTS[l]}
            </Link>
          ))}
        </nav>
        <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="Status">
          {(Object.keys(STATUSES) as StatusKey[]).map((s) => (
            <Link
              key={s}
              href={href(list, s)}
              aria-current={s === status ? "true" : undefined}
              className="press rounded-full border border-line px-3 py-1 text-[13px] text-ink-2 hover:border-ink-3 aria-[current]:border-ink aria-[current]:bg-ink aria-[current]:text-bg"
            >
              {STATUSES[s]}
            </Link>
          ))}
          <span className="ml-auto font-mono text-[12px] text-ink-3">
            {view.total} task{view.total === 1 ? "" : "s"}
          </span>
        </div>

        {view.tasks.length === 0 ? (
          <p className="mt-4 rounded-2xl border border-dashed border-line px-4 py-6 text-center text-[14px] text-ink-3">
            {status === "open" ? (list === "given" ? "Nothing you've given others is open." : "Nothing open. Add a task above.") : "No tasks here."}
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-line rounded-2xl border border-line">
            {view.tasks.map((t) => {
              const mine = t.assignee.id === view.me;
              const fromMe = t.createdBy.id === view.me;
              const overdue = t.status === "open" && t.dueOn && t.dueOn < new Date().toISOString().slice(0, 10);
              const kids = children.get(t.id) ?? [];
              return (
                <li key={t.id} className="px-4 py-3">
                  <div className="flex items-start gap-3">
                    <span
                      aria-hidden
                      className={`mt-1 grid size-4 shrink-0 place-items-center rounded-full border ${t.status === "done" ? "border-ink bg-ink text-bg" : t.status === "cancelled" ? "border-line bg-subtle" : "border-ink-3"}`}
                    >
                      {t.status === "done" && (
                        <svg viewBox="0 0 12 12" className="size-2.5" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="m2.5 6 2.5 2.5 4.5-5" />
                        </svg>
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className={`text-[15px] font-medium ${t.status === "open" ? "text-ink" : "text-ink-3 line-through"}`}>
                        {t.title}
                        {t.status !== "open" && <span className="sr-only"> ({t.status})</span>}
                      </p>
                      {t.notes && <p className="mt-0.5 whitespace-pre-wrap break-words text-[14px] text-body">{t.notes}</p>}
                      <p className="mt-1 text-[13px] text-ink-3">
                        {mine ? (fromMe ? "Your task" : `From ${t.createdBy.name}`) : `Given to ${t.assignee.name}`}
                        {t.createdVia !== "person" && " (via Claude)"}
                        {t.lane && ` · ${t.lane.title}`}
                        {t.dueOn && <span className={overdue ? "font-medium text-danger" : undefined}> · {dueText(t.dueOn, t.status === "open")}</span>}
                        {t.status === "done" && t.doneAt && ` · done ${timeAgo(t.doneAt)}`}
                        {t.status === "open" && ` · added ${timeAgo(t.createdAt)}`}
                      </p>
                      {kids.length > 0 && (
                        <ul className="mt-2 space-y-1 border-l-2 border-line pl-3" aria-label="Handed on">
                          {kids.map((k) => (
                            <li key={k.id} className="text-[13px] text-ink-2">
                              <span className={k.status === "open" ? "" : "line-through"}>{k.title}</span>
                              <span className="text-ink-3"> · {k.assignee.id === view.me ? "you" : k.assignee.name} · {k.status}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      <TaskActions
                        brandId={brandId}
                        task={{ id: t.id, title: t.title, notes: t.notes, status: t.status, dueOn: t.dueOn, version: t.version }}
                        team={view.team}
                        canHandOn={mine && t.depth < MAX_DELEGATION_DEPTH}
                      />
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
