"use client";

import { useActionState } from "react";
import { createBrandAction, type FormState } from "@/app/brands/actions";

/** Businesses the person can add a brand to (owner or admin). With none, the brand starts a business of its own. */
export function CreateBrandForm({ businesses = [], businessId }: { businesses?: { id: string; name: string }[]; businessId?: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(createBrandAction, { error: null });
  return (
    <form action={action} className="mt-8 space-y-3">
      <label className="block">
        <span className="mb-1.5 block text-[13px] text-ink-2">Brand name</span>
        <input
          name="name"
          required
          maxLength={100}
          autoFocus
          autoComplete="off"
          placeholder="e.g. Rootwell"
          aria-invalid={state.error ? true : undefined}
          className="h-11 w-full rounded-lg border border-line bg-bg px-3 text-[15px] outline-none focus:border-focus"
        />
      </label>
      {businesses.length > 0 && (
        <label className="block">
          <span className="mb-1.5 block text-[13px] text-ink-2">Business</span>
          <select
            name="businessId"
            defaultValue={businessId ?? ""}
            className="h-11 w-full rounded-lg border border-line bg-bg px-3 text-[15px] outline-none focus:border-focus"
          >
            <option value="">A new business</option>
            {businesses.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {state.error && (
        <p role="alert" className="text-[13px] text-danger">
          {state.error}
        </p>
      )}
      <button disabled={pending} className="press h-11 w-full rounded-full bg-accent font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60">
        {pending ? "Creating…" : "Create brand"}
      </button>
    </form>
  );
}
