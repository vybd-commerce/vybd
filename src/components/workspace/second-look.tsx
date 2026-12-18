"use client";

import { useActionState } from "react";
import { reviewResearch, type ReviewFormState } from "@/app/brands/research-actions";

interface Claim {
  n: number;
  subject: string;
  field: string;
  claim: string;
  quote: string;
  sourceUrl: string;
  site: string;
  sourceDate: string | null;
  sources: number;
  clashesWith: string[];
}

/** A teammate's second look at the flagged claims of one research request, before the owner decides. */
export function SecondLookForm({ brandId, actionId, claims }: { brandId: string; actionId: string; claims: Claim[] }) {
  const [state, action, pending] = useActionState<ReviewFormState, FormData>(reviewResearch, { error: null, notice: null });
  if (state.notice) return <p className="mt-3 rounded-lg bg-subtle px-3 py-2 text-[14px] text-ink">{state.notice}</p>;
  return (
    <form action={action} className="mt-3">
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="actionId" value={actionId} />
      <ul className="divide-y divide-line rounded-xl border border-line">
        {claims.map((c) => (
          <li key={c.n} className="flex gap-3 py-3 pl-3 pr-4">
            <input
              type="checkbox"
              name="keep"
              value={c.n}
              defaultChecked
              aria-label={`Keep “${c.claim}”`}
              className="mt-1 size-4 shrink-0 accent-[var(--accent)]"
            />
            <div className="min-w-0 flex-1">
              <p className="text-[12px] text-ink-3">
                {c.subject} · {c.field}
              </p>
              <p className="mt-0.5 text-[14px] font-medium text-ink">{c.claim}</p>
              <blockquote className="mt-1.5 border-l-2 border-line pl-3 text-[13px] text-ink-2">
                <span className="sr-only">Quote on the page: </span>“{c.quote}”
              </blockquote>
              <p className="mt-1.5 text-[12px] text-ink-3">
                <a href={c.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="underline underline-offset-2 hover:text-ink">
                  {c.site}
                </a>
                {c.sourceDate && ` · dated ${c.sourceDate}`}
                {` · ${c.sources >= 2 ? `${c.sources} websites agree` : "one source"}`}
              </p>
              {c.clashesWith.length > 0 && (
                <p className="mt-1.5 rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">The brain already says: {c.clashesWith.map((x) => `“${x}”`).join(", ")}.</p>
              )}
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-[13px] text-ink-2">Open the source if you&rsquo;re unsure. Untick anything you don&rsquo;t trust; the owner can&rsquo;t approve what you strike.</p>
        <button
          disabled={pending}
          className="press h-9 shrink-0 whitespace-nowrap rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60"
        >
          {pending ? "Sending…" : "Send to the owner"}
        </button>
      </div>
      {state.error && (
        <p role="alert" className="mt-2 text-[13px] text-danger">
          {state.error}
        </p>
      )}
    </form>
  );
}
