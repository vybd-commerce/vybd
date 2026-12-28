"use client";

import { useActionState } from "react";
import { saveBusiness, type BusinessFormState } from "@/app/businesses/actions";

const input = "h-11 w-full rounded-lg border border-line bg-bg px-3 text-[15px] outline-none focus:border-focus";

/** Name and brain link of a business, for its owner or an admin. */
export function BusinessForm({ id, name, brainSpaceId }: { id: string; name: string; brainSpaceId: string | null }) {
  const [state, action, pending] = useActionState<BusinessFormState, FormData>(saveBusiness, { error: null, notice: null });
  return (
    <form action={action} className="mt-3 space-y-3">
      <input type="hidden" name="businessId" value={id} />
      <label className="block">
        <span className="mb-1.5 block text-[13px] text-ink-2">Name</span>
        <input name="name" required maxLength={100} defaultValue={name} autoComplete="off" className={input} />
      </label>
      <label className="block">
        <span className="mb-1.5 block text-[13px] text-ink-2">Brain space</span>
        <input name="brainSpaceId" defaultValue={brainSpaceId ?? ""} placeholder="biz_…" autoComplete="off" className={`${input} font-mono`} />
        <span className="mt-1 block text-[13px] text-ink-3">
          The id the WhatsApp team bot uses for this business. Leave empty if it isn&rsquo;t on WhatsApp yet.
        </span>
      </label>
      {state.error && (
        <p role="alert" className="text-[13px] text-danger">
          {state.error}
        </p>
      )}
      {state.notice && <p className="text-[13px] text-ink-2">{state.notice}</p>}
      <button disabled={pending} className="press h-10 rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60">
        {pending ? "Saving…" : "Save"}
      </button>
    </form>
  );
}
