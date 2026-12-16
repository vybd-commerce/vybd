"use client";

import { useActionState } from "react";
import { createBrandAction, type FormState } from "@/app/brands/actions";

export function CreateBrandForm() {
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
