"use client";

import { useActionState } from "react";
import { saveResearchReviewersAction, type SettingFormState } from "@/app/brands/settings-actions";

interface Props {
  brandId: string;
  canEdit: boolean;
  openAfterHours: number;
  team: { id: string; name: string; role: string; named: boolean }[];
}

/** The owner names who gives research its second look; everyone else sees who's named. */
export function ResearchReviewersForm({ brandId, canEdit, openAfterHours, team }: Props) {
  const [state, action, pending] = useActionState<SettingFormState, FormData>(saveResearchReviewersAction, { error: null, notice: null });
  const named = team.filter((m) => m.named);
  return (
    <section className="rounded-2xl border border-line bg-bg p-5" aria-labelledby="research-reviewers">
      <h2 id="research-reviewers" className="text-[16px] font-semibold text-ink">
        Who gives research a second look
      </h2>
      <p className="mt-1 text-[14px] text-ink-2">
        Prices, single-source claims and clashes from a teammate&rsquo;s research are read by someone else before {canEdit ? "you approve" : "the owner approves"} them.{" "}
        {named.length
          ? `Named reviewers see them first; after ${openAfterHours} hours anyone on the team can, so nothing waits forever. Nobody reviews their own research.`
          : "With nobody named, anyone on the team except the person who proposed it can."}
      </p>
      {team.length === 0 ? (
        <p className="mt-3 text-[14px] text-ink-3">Nobody else is on the team yet, so flagged research comes straight to you.</p>
      ) : canEdit ? (
        <form action={action} className="mt-3">
          <input type="hidden" name="brandId" value={brandId} />
          <fieldset>
            <legend className="sr-only">Research reviewers</legend>
            <ul className="divide-y divide-line rounded-xl border border-line">
              {team.map((m) => (
                <li key={m.id}>
                  <label className="flex cursor-pointer items-center gap-3 px-4 py-2.5">
                    <input type="checkbox" name="reviewer" value={m.id} defaultChecked={m.named} className="size-4 shrink-0 accent-[var(--accent)]" />
                    <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{m.name}</span>
                    <span className="text-[12px] text-ink-3">{m.role}</span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[13px] text-ink-3">Tick nobody to let anyone review.</p>
            <button disabled={pending} className="press h-9 rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60">
              {pending ? "Saving…" : "Save reviewers"}
            </button>
          </div>
          {state.notice && (
            <p role="status" className="mt-2 text-[13px] text-ink-2">
              {state.notice}
            </p>
          )}
          {state.error && (
            <p role="alert" className="mt-2 text-[13px] text-danger">
              {state.error}
            </p>
          )}
        </form>
      ) : (
        <p className="mt-3 text-[14px] text-ink">{named.length ? `Named: ${named.map((m) => m.name).join(", ")}.` : "Nobody named: anyone can review."}</p>
      )}
    </section>
  );
}
