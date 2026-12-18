"use client";

import { useActionState, useEffect, useState } from "react";
import { decideApproval, type FormState } from "@/app/brands/actions";
import { formIdOf } from "./format";

interface DecideButtonsProps {
  brandId: string;
  approvalId: string;
  /** A batch request with this many items: the card's item checkboxes belong to this form (form={formIdOf(...)}). */
  batch?: number;
  /** Approving isn't possible yet (a step comes first): Approve is disabled, with this reason shown. Reject still works. */
  approveBlocked?: string;
}

/**
 * Approve or reject one request. The server decides once; a second click returns the first result. For a batch the
 * owner unticks items on the card to leave them out: Approve then says how many of them it approves.
 */
export function DecideButtons({ brandId, approvalId, batch = 0, approveBlocked }: DecideButtonsProps) {
  const [state, action, pending] = useActionState<FormState, FormData>(decideApproval, { error: null });
  const formId = formIdOf(approvalId);
  const [picked, setPicked] = useState(batch);
  useEffect(() => {
    if (batch < 2) return;
    const count = () => setPicked(document.querySelectorAll(`input[form="${formId}"][name="only"]:checked`).length);
    const onChange = (e: Event) => {
      if ((e.target as HTMLInputElement | null)?.getAttribute("form") === formId) count();
    };
    count();
    document.addEventListener("change", onChange);
    return () => document.removeEventListener("change", onChange);
  }, [batch, formId]);
  const partial = batch > 1 && picked < batch;
  return (
    <form id={formId} action={action} className="flex flex-col items-stretch gap-2 sm:items-end">
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="approvalId" value={approvalId} />
      {batch > 1 && <input type="hidden" name="batch" value={batch} />}
      <div className="flex gap-2">
        <button
          name="decision"
          value="rejected"
          disabled={pending}
          className="press h-9 flex-1 rounded-full border border-line px-4 font-medium text-ink hover:border-ink-3 disabled:opacity-60 sm:flex-none"
        >
          {batch > 1 ? "Reject all" : "Reject"}
        </button>
        <button
          name="decision"
          value="approved"
          disabled={pending || Boolean(approveBlocked) || (batch > 1 && picked === 0)}
          className="press h-9 flex-1 whitespace-nowrap rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60 sm:flex-none"
        >
          {pending ? "Saving…" : batch > 1 && picked === 0 ? "Approve" : partial ? `Approve ${picked} of ${batch}` : batch > 1 ? `Approve all ${batch}` : "Approve"}
        </button>
      </div>
      {approveBlocked && !state.error && <p className="text-[13px] text-ink-3">{approveBlocked}</p>}
      {!approveBlocked && batch > 1 && picked === 0 && !state.error && <p className="text-[13px] text-ink-3">Tick at least one item to approve, or reject all.</p>}
      {state.error && (
        <p role="alert" className="text-[13px] text-danger">
          {state.error}
        </p>
      )}
    </form>
  );
}
