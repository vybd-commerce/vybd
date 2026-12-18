"use client";

import { useActionState, useState } from "react";
import { draftAction, ideasAction, interviewAction, personaAction, planAction, type PersonalFormState } from "@/app/brands/personal-actions";

const ghost = "press h-9 shrink-0 rounded-full border border-line px-4 text-[14px] font-medium text-ink hover:border-ink-3 disabled:opacity-50";
const quiet = "press h-9 shrink-0 rounded-full px-3 text-[14px] font-medium text-ink-2 hover:bg-subtle hover:text-ink disabled:opacity-50";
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

/** The star on one of your own ideas. */
export function ShortlistToggle({ brandId, ideaId, on, text }: { brandId: string; ideaId: string; on: boolean; text: string }) {
  const [state, action, pending] = useActionState(ideasAction, initial);
  return (
    <form action={action} className="shrink-0">
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="ideaId" value={ideaId} />
      <input type="hidden" name="op" value={on ? "unshortlist" : "shortlist"} />
      <button
        disabled={pending}
        aria-pressed={on}
        aria-label={on ? `Remove “${text}” from the shortlist` : `Shortlist “${text}”`}
        title={on ? "On your shortlist" : "Add to your shortlist"}
        className={`press grid size-9 place-items-center rounded-full text-[18px] leading-none hover:bg-subtle disabled:opacity-50 ${on ? "text-accent" : "text-ink-3"}`}
      >
        {on ? "★" : "☆"}
      </button>
      {state.error && <span role="alert" className="sr-only">{state.error}</span>}
    </form>
  );
}

/** Share with the team / make private, and delete (with a confirm step), for a brainstorm or a draft. */
export function BrainstormActions({ brandId, brainstormId, shared }: { brandId: string; brainstormId: string; shared: boolean }) {
  return <ShareDeleteActions brandId={brandId} idName="brainstormId" id={brainstormId} shared={shared} what="brainstorm and all its ideas" />;
}

export function DraftActions({ brandId, draftId, shared }: { brandId: string; draftId: string; shared: boolean }) {
  return <ShareDeleteActions brandId={brandId} idName="draftId" id={draftId} shared={shared} what="draft" />;
}

/** A plan on the brand's private costs can't be shared (canShare false): only delete is offered. */
export function PlanActions({ brandId, planId, shared, canShare }: { brandId: string; planId: string; shared: boolean; canShare: boolean }) {
  return <ShareDeleteActions brandId={brandId} idName="planId" id={planId} shared={shared} what="price plan" canShare={canShare} />;
}

export function InterviewActions({ brandId, interviewId, shared }: { brandId: string; interviewId: string; shared: boolean }) {
  return <ShareDeleteActions brandId={brandId} idName="interviewId" id={interviewId} shared={shared} what="interview" />;
}

export function PersonaActions({ brandId, personaId, shared }: { brandId: string; personaId: string; shared: boolean }) {
  return <ShareDeleteActions brandId={brandId} idName="personaId" id={personaId} shared={shared} what="persona" />;
}

const ACTIONS = { brainstormId: ideasAction, draftId: draftAction, planId: planAction, interviewId: interviewAction, personaId: personaAction };

function ShareDeleteActions({
  brandId,
  idName,
  id,
  shared,
  what,
  canShare = true,
}: {
  brandId: string;
  idName: keyof typeof ACTIONS;
  id: string;
  shared: boolean;
  what: string;
  canShare?: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  // Keys on the buttons: without them React turns the clicked "Delete" into the submit button mid-click, and the
  // browser submits the form, skipping the confirm step.
  const [state, action, pending] = useActionState(ACTIONS[idName], initial);
  return (
    <form action={action} className="mt-3 flex flex-wrap items-center gap-2">
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name={idName} value={id} />
      {confirm ? (
        <>
          <span className="text-[14px] text-ink-2">Delete this {what}?</span>
          <button key="really-delete" name="op" value="delete" disabled={pending} className="press h-9 rounded-full bg-danger px-4 text-[14px] font-medium text-white disabled:opacity-60">
            {pending ? "…" : "Delete"}
          </button>
          <button key="cancel" type="button" onClick={() => setConfirm(false)} className={quiet}>
            Cancel
          </button>
        </>
      ) : (
        <>
          {(canShare || shared) && (
            <button key="share" name="op" value={shared ? "unshare" : "share"} disabled={pending} className={ghost}>
              {shared ? "Make private" : "Share with the team"}
            </button>
          )}
          <button key="ask-delete" type="button" onClick={() => setConfirm(true)} className={`${quiet} text-danger! hover:bg-danger-soft!`}>
            Delete
          </button>
        </>
      )}
      <Message state={state} />
    </form>
  );
}
