"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { memoryAction, taskAction, type PersonalFormState } from "@/app/brands/personal-actions";

const field = "w-full rounded-lg border border-line bg-bg px-3 text-[15px] text-body outline-none focus:border-ink-3";
const input = `h-10 ${field}`;
const area = `${field} py-2 leading-[1.5]`;
const ghost = "press h-9 shrink-0 rounded-full border border-line px-4 text-[14px] font-medium text-ink hover:border-ink-3 disabled:opacity-50";
const quiet = "press h-9 shrink-0 rounded-full px-3 text-[14px] font-medium text-ink-2 hover:bg-subtle hover:text-ink disabled:opacity-50";
const primary = "press h-10 shrink-0 rounded-full bg-accent px-5 text-[14px] font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60";
const initial: PersonalFormState = { error: null, notice: null };

function Message({ state }: { state: PersonalFormState }) {
  if (state.error)
    return (
      <p role="alert" className="text-[13px] text-danger">
        {state.error}
      </p>
    );
  if (state.notice)
    return (
      <p role="status" className="text-[13px] text-ink-2">
        {state.notice}
      </p>
    );
  return null;
}

/** Clears a form after each success (state.ok changes), so the next note or task starts empty. */
function useResetOnSuccess(state: PersonalFormState) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok) ref.current?.reset();
  }, [state.ok]);
  return ref;
}

// ---------- My memory ----------

export function NewNote({ brandId }: { brandId: string }) {
  const [state, action, pending] = useActionState(memoryAction, initial);
  const ref = useResetOnSuccess(state);
  return (
    <form ref={ref} action={action} className="rounded-2xl border border-line p-4 sm:p-5" aria-labelledby="note-h">
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="op" value="save" />
      <h2 id="note-h" className="text-[16px] font-semibold text-ink">
        Keep a note
      </h2>
      <label htmlFor="note-title" className="sr-only">
        Title (optional)
      </label>
      <input id="note-title" name="title" maxLength={200} placeholder="Title (optional)" className={`${input} mt-3`} />
      <label htmlFor="note-text" className="sr-only">
        Note
      </label>
      <textarea id="note-text" name="text" required rows={3} maxLength={20000} placeholder="A lead, an idea, something to remember…" className={`${area} mt-2`} />
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button disabled={pending} className={primary}>
          {pending ? "Saving…" : "Save note"}
        </button>
        <Message state={state} />
      </div>
    </form>
  );
}

type Note = { id: string; title: string | null; text: string };

/** One note's actions: edit, share with the brand, forget. One panel open at a time. */
export function NoteActions({ brandId, note, canShare, canChooseRestricted, isOwner }: { brandId: string; note: Note; canShare: boolean; canChooseRestricted: boolean; isOwner: boolean }) {
  const [open, setOpen] = useState<null | "edit" | "share" | "forget">(null);
  const [state, action, pending] = useActionState(memoryAction, initial);
  // Close the panel once a change goes through (adjusting state while rendering, not in an effect).
  const [seen, setSeen] = useState(state.ok);
  if (state.ok !== seen) {
    setSeen(state.ok);
    setOpen(null);
  }

  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-center gap-1">
        <button type="button" onClick={() => setOpen(open === "edit" ? null : "edit")} aria-expanded={open === "edit"} className={quiet}>
          Edit
        </button>
        {canShare && (
          <button type="button" onClick={() => setOpen(open === "share" ? null : "share")} aria-expanded={open === "share"} className={quiet}>
            Share with the brand
          </button>
        )}
        <button type="button" onClick={() => setOpen(open === "forget" ? null : "forget")} aria-expanded={open === "forget"} className={`${quiet} text-danger! hover:bg-danger-soft!`}>
          Forget
        </button>
        {!open && <Message state={state} />}
      </div>

      {open && (
        <form action={action} className="mt-2 flex flex-col gap-2 rounded-xl bg-subtle p-3">
          <input type="hidden" name="brandId" value={brandId} />
          <input type="hidden" name="memoryId" value={note.id} />
          <input type="hidden" name="op" value={open} />
          {open === "forget" ? (
            <p className="text-[14px] text-ink-2">Delete this note for good?{" "}A copy already shared with the brand stays in its knowledge.</p>
          ) : (
            <>
              {open === "share" && (
                <p className="text-[13px] text-ink-2">
                  This becomes a knowledge item the team and their AIs can search. Tidy it up first if you like; {isOwner ? "it's shared as soon as you press Share." : "the owner approves it before it's shared."} Your private note stays.
                </p>
              )}
              <label className="text-[13px] font-medium text-ink-2" htmlFor={`t-${open}-${note.id}`}>
                Title{open === "edit" ? " (optional)" : ""}
              </label>
              <input id={`t-${open}-${note.id}`} name="title" defaultValue={note.title ?? (open === "share" ? note.text.split("\n")[0].slice(0, 80) : "")} required={open === "share"} maxLength={200} className={input} />
              <label className="text-[13px] font-medium text-ink-2" htmlFor={`x-${open}-${note.id}`}>
                Text
              </label>
              <textarea id={`x-${open}-${note.id}`} name="text" defaultValue={note.text} required rows={4} maxLength={20000} className={area} />
              {open === "share" && canChooseRestricted && (
                <>
                  <label className="text-[13px] font-medium text-ink-2" htmlFor={`v-${note.id}`}>
                    Who can see it
                  </label>
                  <select id={`v-${note.id}`} name="visibility" defaultValue="brand" className={`${input} sm:w-72`}>
                    <option value="brand">Everyone on the team</option>
                    <option value="restricted">Owner and admins only</option>
                  </select>
                </>
              )}
            </>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button disabled={pending} className={open === "forget" ? "press h-9 rounded-full bg-danger px-4 text-[14px] font-medium text-white disabled:opacity-60" : ghost}>
              {pending ? "…" : open === "forget" ? "Forget it" : open === "share" ? (isOwner ? "Share" : "Ask to share") : "Save"}
            </button>
            <button type="button" onClick={() => setOpen(null)} className={quiet}>
              Cancel
            </button>
            <Message state={state} />
          </div>
        </form>
      )}
    </div>
  );
}

// ---------- Tasks ----------

type Person = { userId: string; name: string; you: boolean };

type LaneLite = { key: string; title: string; owner: { id: string; name: string } | null; you: boolean; open: number; done: number };

/** One lane: who owns it, its counts across the team, and Take / Give back. Owners and admins also rename or remove it. */
export function LaneCard({ brandId, lane, canFree, href, current }: { brandId: string; lane: LaneLite; canFree: boolean; href: string; current: boolean }) {
  const [state, action, pending] = useActionState(taskAction, initial);
  const [manage, setManage] = useState<null | "rename" | "remove">(null);
  const [seen, setSeen] = useState(state.ok);
  if (state.ok !== seen) {
    setSeen(state.ok);
    setManage(null);
  }
  const op = !lane.owner ? "claim" : lane.you || canFree ? "release" : null;
  const tasks = lane.open + lane.done;
  return (
    <li className={`flex flex-col rounded-2xl border p-3 ${current ? "border-ink" : "border-line"}`}>
      <a href={href} aria-current={current ? "true" : undefined} className="text-[15px] font-medium text-ink hover:underline">
        {lane.title}
      </a>
      <p className="mt-0.5 text-[13px] text-ink-2">{lane.owner ? (lane.you ? "You own it" : lane.owner.name) : "Nobody yet"}</p>
      <p className="mt-0.5 font-mono text-[12px] text-ink-3">
        {lane.open} open · {lane.done} done
      </p>
      {op && !manage && (
        <form action={action} className="mt-2">
          <input type="hidden" name="brandId" value={brandId} />
          <input type="hidden" name="op" value={op} />
          <input type="hidden" name="laneKey" value={lane.key} />
          <button disabled={pending} className={op === "claim" ? ghost : quiet}>
            {op === "claim" ? "Take it on" : lane.you ? "Give back" : "Free it"}
          </button>
        </form>
      )}
      {canFree && !manage && (
        <div className="mt-1 flex gap-3 text-[12px] text-ink-3">
          <button type="button" onClick={() => setManage("rename")} className="hover:text-ink">
            Rename
          </button>
          <button type="button" onClick={() => setManage("remove")} className="hover:text-ink">
            Remove
          </button>
        </div>
      )}
      {manage === "rename" && (
        <form action={action} className="mt-2 flex flex-col gap-1.5">
          <input type="hidden" name="brandId" value={brandId} />
          <input type="hidden" name="op" value="rename_lane" />
          <input type="hidden" name="laneKey" value={lane.key} />
          <label htmlFor={`lane-${lane.key}-name`} className="sr-only">
            New name for {lane.title}
          </label>
          <input id={`lane-${lane.key}-name`} name="title" required maxLength={40} defaultValue={lane.title} autoFocus className={input} />
          <div className="flex gap-2">
            <button disabled={pending} className={ghost}>
              Save
            </button>
            <button type="button" onClick={() => setManage(null)} className={quiet}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {manage === "remove" && (
        <form action={action} className="mt-2 flex flex-col gap-1.5">
          <input type="hidden" name="brandId" value={brandId} />
          <input type="hidden" name="op" value="remove_lane" />
          <input type="hidden" name="laneKey" value={lane.key} />
          <p className="text-[12px] text-ink-2">
            {tasks ? `Its ${tasks} ${tasks === 1 ? "task stays" : "tasks stay"} with the people on them, outside any lane.` : "It has no tasks."}
            {lane.owner && !lane.you ? ` ${lane.owner.name} owns it.` : ""}
          </p>
          <div className="flex gap-2">
            <button disabled={pending} className={ghost}>
              Remove {lane.title}
            </button>
            <button type="button" onClick={() => setManage(null)} className={quiet}>
              Keep it
            </button>
          </div>
        </form>
      )}
      <Message state={state} />
    </li>
  );
}

/** Owners and admins: a new lane at the end. */
export function AddLane({ brandId }: { brandId: string }) {
  const [state, action, pending] = useActionState(taskAction, initial);
  const ref = useResetOnSuccess(state);
  return (
    <form ref={ref} action={action} className="mt-3 flex flex-wrap items-center gap-2">
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="op" value="add_lane" />
      <label htmlFor="lane-new" className="sr-only">
        New lane
      </label>
      <input id="lane-new" name="title" required maxLength={40} placeholder="New lane, such as Finance" className={`${input} max-w-[260px]`} />
      <button disabled={pending} className={ghost}>
        {pending ? "Adding…" : "Add lane"}
      </button>
      <Message state={state} />
    </form>
  );
}

export function NewTask({ brandId, team, delegateNote, lanes = [], laneKey = null }: { brandId: string; team: Person[]; delegateNote: string | null; lanes?: LaneLite[]; laneKey?: string | null }) {
  const [state, action, pending] = useActionState(taskAction, initial);
  const ref = useResetOnSuccess(state);
  const me = team.find((p) => p.you)?.userId ?? "";
  const [assignee, setAssignee] = useState(me);
  const [seen, setSeen] = useState(state.ok);
  if (state.ok !== seen) {
    setSeen(state.ok);
    setAssignee(me);
  }
  const forSomeoneElse = assignee !== me;
  return (
    <form ref={ref} action={action} className="rounded-2xl border border-line p-4 sm:p-5" aria-labelledby="task-h">
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="op" value="create" />
      <h2 id="task-h" className="text-[16px] font-semibold text-ink">
        New task
      </h2>
      <label htmlFor="task-title" className="sr-only">
        What needs doing
      </label>
      <input id="task-title" name="title" required maxLength={200} placeholder="What needs doing" className={`${input} mt-3`} />
      <label htmlFor="task-notes" className="sr-only">
        Notes (optional)
      </label>
      <textarea id="task-notes" name="notes" rows={2} maxLength={5000} placeholder="Notes (optional): context, links, what done looks like" className={`${area} mt-2`} />
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <div>
          <label htmlFor="task-who" className="text-[13px] font-medium text-ink-2">
            Who does it
          </label>
          <select id="task-who" name="assigneeId" value={assignee} onChange={(e) => setAssignee(e.target.value)} className={`${input} mt-1`}>
            {team.map((p) => (
              <option key={p.userId} value={p.userId}>
                {p.you ? `Me (${p.name})` : p.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="task-due" className="text-[13px] font-medium text-ink-2">
            Due (optional)
          </label>
          <input id="task-due" name="dueOn" type="date" className={`${input} mt-1`} />
        </div>
        {lanes.length > 0 && (
          <div className="sm:col-span-2">
            <label htmlFor="task-lane" className="text-[13px] font-medium text-ink-2">
              Lane (optional)
            </label>
            <select id="task-lane" name="laneKey" defaultValue={laneKey ?? ""} className={`${input} mt-1`}>
              <option value="">No lane</option>
              {lanes.map((l) => (
                <option key={l.key} value={l.key}>
                  {l.title}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {forSomeoneElse && delegateNote && <p className="mt-2 text-[13px] text-ink-2">{delegateNote}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button disabled={pending} className={primary}>
          {pending ? "Saving…" : forSomeoneElse ? "Give task" : "Add to my list"}
        </button>
        <Message state={state} />
      </div>
    </form>
  );
}

type TaskLite = { id: string; title: string; notes: string; status: "open" | "done" | "cancelled"; dueOn: string | null; version: number };

/** Done / reopen, and the edit panel. */
export function TaskActions({ brandId, task, team, canHandOn }: { brandId: string; task: TaskLite; team: Person[]; canHandOn: boolean }) {
  const [open, setOpen] = useState<null | "edit" | "handon">(null);
  const [state, action, pending] = useActionState(taskAction, initial);
  const [hState, hAction, hPending] = useActionState(taskAction, initial);
  const [seen, setSeen] = useState(`${state.ok}/${hState.ok}`);
  if (`${state.ok}/${hState.ok}` !== seen) {
    setSeen(`${state.ok}/${hState.ok}`);
    setOpen(null);
  }
  const status = (s: TaskLite["status"], label: string, cls = ghost) => (
    <form action={action}>
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="taskId" value={task.id} />
      <input type="hidden" name="op" value="status" />
      <input type="hidden" name="status" value={s} />
      <button disabled={pending} className={cls}>
        {label}
      </button>
    </form>
  );
  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-center gap-1">
        {task.status === "open" ? status("done", "Mark done") : status("open", "Reopen")}
        <button type="button" onClick={() => setOpen(open === "edit" ? null : "edit")} aria-expanded={open === "edit"} className={quiet}>
          Edit
        </button>
        {task.status === "open" && canHandOn && (
          <button type="button" onClick={() => setOpen(open === "handon" ? null : "handon")} aria-expanded={open === "handon"} className={quiet}>
            Hand on part
          </button>
        )}
        {task.status === "open" && status("cancelled", "Cancel task", quiet)}
        {!open && <Message state={state.notice || state.error ? state : hState} />}
      </div>

      {open === "edit" && (
        <form action={action} className="mt-2 flex flex-col gap-2 rounded-xl bg-subtle p-3">
          <input type="hidden" name="brandId" value={brandId} />
          <input type="hidden" name="taskId" value={task.id} />
          <input type="hidden" name="op" value="edit" />
          <input type="hidden" name="baseVersion" value={task.version} />
          <label className="text-[13px] font-medium text-ink-2" htmlFor={`tt-${task.id}`}>
            Title
          </label>
          <input id={`tt-${task.id}`} name="title" defaultValue={task.title} required maxLength={200} className={input} />
          <label className="text-[13px] font-medium text-ink-2" htmlFor={`tn-${task.id}`}>
            Notes
          </label>
          <textarea id={`tn-${task.id}`} name="notes" defaultValue={task.notes} rows={3} maxLength={5000} className={area} />
          <label className="text-[13px] font-medium text-ink-2" htmlFor={`td-${task.id}`}>
            Due
          </label>
          <input id={`td-${task.id}`} name="dueOn" type="date" defaultValue={task.dueOn ?? ""} className={`${input} sm:w-56`} />
          <div className="flex flex-wrap items-center gap-2">
            <button disabled={pending} className={ghost}>
              {pending ? "Saving…" : "Save"}
            </button>
            <button type="button" onClick={() => setOpen(null)} className={quiet}>
              Cancel
            </button>
            <Message state={state} />
          </div>
        </form>
      )}

      {open === "handon" && (
        <form action={hAction} className="mt-2 flex flex-col gap-2 rounded-xl bg-subtle p-3">
          <input type="hidden" name="brandId" value={brandId} />
          <input type="hidden" name="parentId" value={task.id} />
          <input type="hidden" name="op" value="create" />
          <label className="text-[13px] font-medium text-ink-2" htmlFor={`ht-${task.id}`}>
            The part to hand on
          </label>
          <input id={`ht-${task.id}`} name="title" required maxLength={200} className={input} />
          <label className="text-[13px] font-medium text-ink-2" htmlFor={`hw-${task.id}`}>
            Who does it
          </label>
          <select id={`hw-${task.id}`} name="assigneeId" className={`${input} sm:w-72`} defaultValue={team.find((p) => !p.you)?.userId}>
            {team.map((p) => (
              <option key={p.userId} value={p.userId}>
                {p.you ? `Me (${p.name})` : p.name}
              </option>
            ))}
          </select>
          <div className="flex flex-wrap items-center gap-2">
            <button disabled={hPending} className={ghost}>
              {hPending ? "Saving…" : "Hand on"}
            </button>
            <button type="button" onClick={() => setOpen(null)} className={quiet}>
              Cancel
            </button>
            <Message state={hState} />
          </div>
        </form>
      )}
    </div>
  );
}
