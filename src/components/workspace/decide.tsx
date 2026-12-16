"use client";

import { useActionState } from "react";
import { decideApproval, type FormState } from "@/app/brands/actions";

interface DecideButtonsProps {
  brandId: string;
  approvalId: string;
}

/** Approve or reject one request. The server decides once; a second click returns the first result. */
export function DecideButtons({ brandId, approvalId }: DecideButtonsProps) {
  const [state, action, pending] = useActionState<FormState, FormData>(decideApproval, { error: null });
  return (
    <form action={action} className="flex flex-col items-stretch gap-2 sm:items-end">
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="approvalId" value={approvalId} />
      <div className="flex gap-2">
        <button
          name="decision"
          value="rejected"
          disabled={pending}
          className="press h-9 flex-1 rounded-full border border-line px-4 font-medium text-ink hover:border-ink-3 disabled:opacity-60 sm:flex-none"
        >
          Reject
        </button>
        <button
          name="decision"
          value="approved"
          disabled={pending}
          className="press h-9 flex-1 rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60 sm:flex-none"
        >
          {pending ? "Saving…" : "Approve"}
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
