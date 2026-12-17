"use client";

import { useActionState, useState } from "react";
import { deleteSupplierAction, saveSupplierAction, type SupplierFormState } from "@/app/brands/suppliers-actions";

const input = "mt-1.5 h-10 w-full rounded-lg border border-line bg-bg px-3 text-[15px] text-body outline-none focus:border-ink-3";
const label = "text-[14px] font-medium text-ink";
const hint = "mt-0.5 text-[13px] text-ink-3";
const submit = "press h-10 shrink-0 rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60";
const ghost = "press h-9 rounded-full border border-line px-4 text-[14px] font-medium text-ink hover:border-ink-3 disabled:opacity-50";
const initial: SupplierFormState = { error: null, notice: null };

export interface SupplierDraft {
  name: string;
  contact: string | null;
  website: string | null;
  location: string | null;
  leadTimeDays: number | null;
  minOrderQuantity: number | null;
  currency: string;
  notes: string;
}

const opt = (k: string, text: string) => (
  <>
    {text} <span className="font-normal text-ink-3">{k}</span>
  </>
);

/** Add or edit a supplier. Every field is sent; empty means none. */
export function SupplierEditor({ brandId, supplierId, version, draft, appliesDirectly }: { brandId: string; supplierId?: string; version?: number; draft: SupplierDraft; appliesDirectly: boolean }) {
  const [state, action, pending] = useActionState(saveSupplierAction, initial);
  return (
    <form key={version} action={action} className="mt-8 space-y-5">
      <input type="hidden" name="brandId" value={brandId} />
      {supplierId && <input type="hidden" name="supplierId" value={supplierId} />}
      {version && <input type="hidden" name="baseVersion" value={version} />}
      <div>
        <label htmlFor="s-name" className={label}>
          Name
        </label>
        <input id="s-name" name="name" required maxLength={200} defaultValue={draft.name} placeholder="e.g. Hearth Wicks" className={input} />
      </div>
      <div>
        <label htmlFor="s-contact" className={label}>
          {opt("(optional)", "Contact")}
        </label>
        <p id="s-contact-hint" className={hint}>
          Who to talk to and how: a person, an email, a phone number.
        </p>
        <input id="s-contact" name="contact" maxLength={500} defaultValue={draft.contact ?? ""} aria-describedby="s-contact-hint" className={input} />
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor="s-web" className={label}>
            {opt("(optional)", "Website")}
          </label>
          <input id="s-web" name="website" type="url" maxLength={500} defaultValue={draft.website ?? ""} placeholder="https://" className={input} />
        </div>
        <div>
          <label htmlFor="s-loc" className={label}>
            {opt("(optional)", "Ships from")}
          </label>
          <input id="s-loc" name="location" maxLength={200} defaultValue={draft.location ?? ""} placeholder="e.g. Portland, OR" className={input} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-5 sm:grid-cols-3">
        <div>
          <label htmlFor="s-lead" className={label}>
            Lead time <span className="font-normal text-ink-3">(days)</span>
          </label>
          <input id="s-lead" name="leadTimeDays" inputMode="numeric" pattern="\d{1,4}" title="A whole number of days" defaultValue={draft.leadTimeDays ?? ""} className={input} />
        </div>
        <div>
          <label htmlFor="s-moq" className={label}>
            Minimum order <span className="font-normal text-ink-3">(units)</span>
          </label>
          <input id="s-moq" name="minOrderQuantity" inputMode="numeric" pattern="\d{1,10}" title="A whole number of units" defaultValue={draft.minOrderQuantity ?? ""} className={input} />
        </div>
        <div>
          <label htmlFor="s-cur" className={label}>
            Currency
          </label>
          <input id="s-cur" name="currency" maxLength={3} defaultValue={draft.currency} className={`${input} uppercase`} />
        </div>
      </div>
      <div>
        <label htmlFor="s-notes" className={label}>
          {opt("(optional)", "Notes")}
        </label>
        <p id="s-notes-hint" className={hint}>
          Terms, quality, burn tests, anything worth knowing.
        </p>
        <textarea
          id="s-notes"
          name="notes"
          rows={4}
          maxLength={5000}
          defaultValue={draft.notes}
          aria-describedby="s-notes-hint"
          className="mt-1.5 w-full resize-y rounded-lg border border-line bg-bg px-3 py-2 text-[15px] leading-6 text-body outline-none focus:border-ink-3"
        />
      </div>
      {!appliesDirectly && (
        <div>
          <label htmlFor="s-note" className={label}>
            {opt("(optional)", "Note for the owner")}
          </label>
          <input id="s-note" name="note" maxLength={500} placeholder="Why this change?" className={input} />
        </div>
      )}
      <div className="sticky bottom-0 -mx-4 flex flex-col gap-2 border-t border-line bg-bg px-4 py-4 sm:flex-row sm:items-center sm:justify-between md:-mx-6 md:px-6">
        <div aria-live="polite" className="text-[14px]">
          {state.error ? (
            <p role="alert" className="text-danger">
              {state.error}
            </p>
          ) : (
            <p className={state.notice ? "text-ink" : "text-ink-3"}>
              {state.notice ?? (appliesDirectly ? (supplierId ? "Changes save straight away." : "It's added straight away.") : "The owner approves it before it counts.")}
            </p>
          )}
        </div>
        <button type="submit" disabled={pending} className={submit}>
          {pending ? "Saving…" : !appliesDirectly ? "Send for approval" : supplierId ? "Save changes" : "Add supplier"}
        </button>
      </div>
    </form>
  );
}

export function DeleteSupplier({ brandId, supplierId, version, links, appliesDirectly }: { brandId: string; supplierId: string; version: number; links: number; appliesDirectly: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const [state, action, pending] = useActionState(deleteSupplierAction, initial);
  if (state.notice) return <p className="text-[14px] text-ink">{state.notice}</p>;
  if (!confirming) {
    return (
      <button type="button" onClick={() => setConfirming(true)} className="press h-9 rounded-full border border-line px-4 text-[14px] font-medium text-danger hover:border-danger">
        {appliesDirectly ? "Delete supplier" : "Ask to delete"}
      </button>
    );
  }
  return (
    <form action={action} className="flex flex-col gap-2 sm:flex-row sm:items-center">
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="supplierId" value={supplierId} />
      <input type="hidden" name="baseVersion" value={version} />
      <p className="text-[14px] text-ink-2">
        {appliesDirectly ? "Delete it for good?" : "Ask the owner to delete it?"}
        {links > 0 && ` It's removed from the ${links} variant${links === 1 ? "" : "s"} it supplies; the products stay.`}
      </p>
      <div className="flex gap-2">
        <button type="button" onClick={() => setConfirming(false)} className={ghost}>
          Cancel
        </button>
        <button type="submit" disabled={pending} className="press h-9 shrink-0 rounded-full bg-danger px-4 text-[14px] font-medium text-white disabled:opacity-60">
          {pending ? "Deleting…" : appliesDirectly ? "Delete for good" : "Send request"}
        </button>
      </div>
      {state.error && (
        <p role="alert" className="text-[13px] text-danger">
          {state.error}
        </p>
      )}
    </form>
  );
}
