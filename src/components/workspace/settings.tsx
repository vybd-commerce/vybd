"use client";

import { useActionState, useState } from "react";
import { saveSettingAction, type SettingFormState } from "@/app/brands/settings-actions";

type Verdict = "auto" | "ask" | "block";
const MODE_LABELS: Record<Verdict, string> = { auto: "Runs on its own", ask: "Asks you first", block: "Never runs" };
const initial: SettingFormState = { error: null, notice: null };

export interface SettingRow {
  actionClass: string;
  name: string;
  about: string;
  modes: readonly Verdict[];
  fixed: string | null;
  limit: { label: string; help: string; appliesTo: Verdict; default: number | null } | null;
  mode: Verdict;
  value: number | null;
  version: number;
  changed: string | null;
}

/** One kind of action: its modes as a segmented choice, its limit, and Save. Read-only when the viewer isn't the owner. */
export function SettingForm({ brandId, row, canEdit }: { brandId: string; row: SettingRow; canEdit: boolean }) {
  const [state, action, pending] = useActionState(saveSettingAction, initial);
  const [mode, setMode] = useState<Verdict>(row.mode);
  const id = `set-${row.actionClass}`;
  const editable = canEdit && row.modes.length > 0;
  const showLimit = row.limit && mode === row.limit.appliesTo;
  const dirty = mode !== row.mode;
  return (
    <form action={action} className="rounded-2xl border border-line p-4 sm:p-5" aria-labelledby={`${id}-h`}>
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="actionClass" value={row.actionClass} />
      <input type="hidden" name="baseVersion" value={row.version} />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 id={`${id}-h`} className="text-[16px] font-semibold text-ink">
            {row.name}
          </h2>
          <p className="text-[13px] text-ink-2">{row.about}</p>
        </div>
        {editable ? (
          <fieldset className="shrink-0">
            <legend className="sr-only">What {row.name.toLowerCase()} do</legend>
            <div className="flex rounded-full border border-line p-0.5">
              {row.modes.map((m) => (
                <label
                  key={m}
                  className={`press cursor-pointer whitespace-nowrap rounded-full px-3 py-1.5 text-[13px] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ink-3 ${mode === m ? "bg-ink font-medium text-bg" : "text-ink-2 hover:text-ink"}`}
                >
                  <input type="radio" name="mode" value={m} checked={mode === m} onChange={() => setMode(m)} className="sr-only" />
                  {MODE_LABELS[m]}
                </label>
              ))}
            </div>
          </fieldset>
        ) : (
          <span className="shrink-0 self-start rounded-full bg-subtle px-3 py-1.5 text-[13px] font-medium text-ink">{MODE_LABELS[row.mode]}</span>
        )}
      </div>
      {row.fixed && <p className="mt-2 text-[13px] text-ink-3">{row.fixed}</p>}
      {row.limit && (showLimit || !editable) && (
        <div className="mt-3 flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
          <label htmlFor={`${id}-limit`} className="text-[13px] font-medium text-ink">
            {row.limit.label}
          </label>
          {editable ? (
            <input
              id={`${id}-limit`}
              name="limit"
              inputMode="numeric"
              pattern="\d{1,6}"
              title="A whole number of credits"
              defaultValue={row.value ?? ""}
              aria-describedby={`${id}-limit-help`}
              className="h-9 w-28 rounded-lg border border-line bg-bg px-3 text-[14px] text-body outline-none focus:border-ink-3"
            />
          ) : (
            <span className="text-[13px] text-ink">{row.value === null ? "none" : `${row.value} credits`}</span>
          )}
          <span id={`${id}-limit-help`} className="text-[12px] text-ink-3">
            {row.limit.help}
          </span>
        </div>
      )}
      {editable && (
        <div className="mt-3 flex items-center justify-between gap-3 border-t border-line pt-3">
          <p aria-live="polite" className={`text-[13px] ${state.error ? "text-danger" : state.notice ? "text-ink" : "text-ink-3"}`} role={state.error ? "alert" : undefined}>
            {state.error ?? state.notice ?? row.changed ?? "Default"}
          </p>
          <button type="submit" disabled={pending} className={`press h-9 shrink-0 rounded-full px-4 text-[14px] font-medium disabled:opacity-60 ${dirty ? "bg-accent text-accent-ink hover:bg-accent-hover" : "border border-line text-ink hover:border-ink-3"}`}>
            {pending ? "Saving…" : "Save"}
          </button>
        </div>
      )}
      {!editable && row.changed && <p className="mt-2 text-[12px] text-ink-3">{row.changed}</p>}
    </form>
  );
}
