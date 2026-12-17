"use client";

import { useActionState } from "react";
import { saveBrief, type BriefFormState } from "@/app/brands/actions";

type Field = { key: string; label: string; hint: string; list: boolean; required: boolean; value: string };

interface BriefEditorProps {
  brandId: string;
  version: number;
  fields: Field[];
  /** The owner saves straight away; everyone else's edits go to the owner for approval. */
  appliesDirectly: boolean;
}

/** The whole brief as one form. Only fields that changed are sent; the server works out which. */
export function BriefEditor({ brandId, version, fields, appliesDirectly }: BriefEditorProps) {
  const [state, action, pending] = useActionState<BriefFormState, FormData>(saveBrief, { error: null, notice: null });
  return (
    // Remounts on a new version, so the boxes show what was saved.
    <form key={version} action={action} className="mt-8 space-y-6">
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="baseVersion" value={version} />

      {fields.map((f) => (
        <div key={f.key}>
          <label htmlFor={`brief-${f.key}`} className="flex items-center gap-1.5 text-[14px] font-medium text-ink">
            {f.label}
            {f.required && <span className="rounded-full bg-subtle px-1.5 text-[11px] font-normal text-ink-3">needed to be usable</span>}
          </label>
          <p id={`brief-${f.key}-hint`} className="mt-0.5 text-[13px] text-ink-3">
            {f.list ? `${f.hint.replace(/,? e\.g\. \[.*\]\.?$/, ".")} One per line.` : f.hint}
          </p>
          {f.key === "oneLiner" || f.key === "price" ? (
            <input
              id={`brief-${f.key}`}
              name={f.key}
              defaultValue={f.value}
              maxLength={f.key === "price" ? 200 : 300}
              aria-describedby={`brief-${f.key}-hint`}
              className="mt-2 h-10 w-full rounded-lg border border-line bg-bg px-3 text-[15px] text-body outline-none focus:border-ink-3"
            />
          ) : (
            <textarea
              id={`brief-${f.key}`}
              name={f.key}
              defaultValue={f.value}
              rows={f.list ? Math.max(3, f.value.split("\n").length + 1) : 3}
              maxLength={f.list ? undefined : 2000}
              aria-describedby={`brief-${f.key}-hint`}
              className="mt-2 w-full resize-y rounded-lg border border-line bg-bg px-3 py-2 text-[15px] leading-6 text-body outline-none focus:border-ink-3"
            />
          )}
        </div>
      ))}

      {!appliesDirectly && (
        <div>
          <label htmlFor="brief-note" className="text-[14px] font-medium text-ink">
            Note for the owner <span className="font-normal text-ink-3">(optional)</span>
          </label>
          <input
            id="brief-note"
            name="note"
            maxLength={500}
            placeholder="Why this change?"
            className="mt-2 h-10 w-full rounded-lg border border-line bg-bg px-3 text-[15px] text-body outline-none focus:border-ink-3"
          />
        </div>
      )}

      <div className="sticky bottom-0 -mx-4 flex flex-col gap-2 border-t border-line bg-bg px-4 py-4 sm:flex-row sm:items-center sm:justify-between md:-mx-6 md:px-6">
        <div aria-live="polite" className="text-[14px]">
          {state.error ? (
            <p role="alert" className="text-danger">
              {state.error}
            </p>
          ) : state.notice ? (
            <p className="text-ink">{state.notice}</p>
          ) : (
            <p className="text-ink-3">{appliesDirectly ? "Changes save as a new version straight away." : "The owner approves your changes before they count."}</p>
          )}
        </div>
        <button
          type="submit"
          disabled={pending}
          className="press h-10 shrink-0 rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60"
        >
          {pending ? "Saving…" : appliesDirectly ? "Save changes" : "Send for approval"}
        </button>
      </div>
    </form>
  );
}
