"use client";

import { useActionState, useState } from "react";
import { saveBeliefAction, switchBeliefAction, type BeliefFormState } from "@/app/brands/beliefs-actions";

const input = "mt-1.5 h-10 w-full rounded-lg border border-line bg-bg px-3 text-[15px] text-body outline-none focus:border-ink-3";
const label = "text-[14px] font-medium text-ink";
const hint = "mt-0.5 text-[13px] text-ink-3";
const submit = "press h-10 shrink-0 rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60";
const initial: BeliefFormState = { error: null, notice: null };

type Kind = "voice" | "value" | "rule";
export interface BeliefDraft {
  kind: Kind;
  text: string;
  enforce: { type: "price_floor"; minPrice: string | number } | { type: "banned_supplier"; names: string[] } | { type: "banned_words"; words: string[] } | null;
}

const KINDS: { value: Kind; name: string; help: string; placeholder: string }[] = [
  { value: "voice", name: "Voice", help: "How the brand speaks.", placeholder: "e.g. Warm, plain, no hype" },
  { value: "value", name: "Value", help: "What it stands for.", placeholder: "e.g. Only plant wax and real botanicals" },
  { value: "rule", name: "Rule", help: "What it never does.", placeholder: "e.g. Never sell under $30" },
];

/** Add or change a belief. A rule can be enforced: policy then blocks any change that breaks it, from anyone. */
export function BeliefEditor({ brandId, beliefId, version, draft, appliesDirectly }: { brandId: string; beliefId?: string; version?: number; draft: BeliefDraft; appliesDirectly: boolean }) {
  const [state, action, pending] = useActionState(saveBeliefAction, initial);
  const [kind, setKind] = useState<Kind>(draft.kind);
  const [enforce, setEnforce] = useState<"none" | "price_floor" | "banned_supplier" | "banned_words">(draft.enforce?.type ?? "none");
  const k = KINDS.find((x) => x.value === kind)!;
  return (
    <form key={version} action={action} className="mt-6 space-y-5">
      <input type="hidden" name="brandId" value={brandId} />
      {beliefId && <input type="hidden" name="beliefId" value={beliefId} />}
      {version && <input type="hidden" name="baseVersion" value={version} />}
      <fieldset>
        <legend className={label}>Kind</legend>
        <div className="mt-1.5 grid grid-cols-3 gap-2" role="radiogroup">
          {KINDS.map((x) => (
            <label
              key={x.value}
              className={`press flex cursor-pointer flex-col rounded-xl border px-3 py-2 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ink-3 ${kind === x.value ? "border-ink bg-subtle" : "border-line hover:border-ink-3"}`}
            >
              <input type="radio" name="kind" value={x.value} checked={kind === x.value} onChange={() => setKind(x.value)} className="sr-only" />
              <span className="text-[14px] font-medium text-ink">{x.name}</span>
              <span className="text-[12px] text-ink-3">{x.help}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div>
        <label htmlFor="b-text" className={label}>
          In one sentence
        </label>
        <textarea
          id="b-text"
          name="text"
          required
          rows={2}
          maxLength={500}
          defaultValue={draft.text}
          placeholder={k.placeholder}
          className="mt-1.5 w-full resize-y rounded-lg border border-line bg-bg px-3 py-2 text-[15px] leading-6 text-body outline-none focus:border-ink-3"
        />
      </div>
      {kind === "rule" && (
        <fieldset className="rounded-xl border border-line p-4">
          <legend className={`${label} px-1`}>Enforce it?</legend>
          <p className={hint}>An enforced rule blocks any change that breaks it, from anyone, the owner included. Otherwise agents follow it but nothing is blocked.</p>
          <div className="mt-3 space-y-2 text-[14px] text-ink">
            {(
              [
                ["none", "No, agents follow it"],
                ["price_floor", "Yes: a lowest price"],
                ["banned_supplier", "Yes: suppliers we never use"],
                ["banned_words", "Yes: words we never say"],
              ] as const
            ).map(([v, name]) => (
              <label key={v} className="flex items-center gap-2">
                <input type="radio" name="enforce" value={v} checked={enforce === v} onChange={() => setEnforce(v)} className="accent-[var(--accent)]" />
                {name}
              </label>
            ))}
          </div>
          {enforce === "price_floor" && (
            <div className="mt-3 max-w-[200px]">
              <label htmlFor="b-min" className={label}>
                Lowest price
              </label>
              <input
                id="b-min"
                name="minPrice"
                required
                inputMode="decimal"
                pattern="\d{1,10}(\.\d{1,2})?"
                title="An amount like 30 or 30.00"
                defaultValue={draft.enforce?.type === "price_floor" ? String(draft.enforce.minPrice) : ""}
                placeholder="30.00"
                className={input}
              />
            </div>
          )}
          {enforce === "banned_words" && (
            <div className="mt-3">
              <label htmlFor="b-words" className={label}>
                Words or phrases, one per line
              </label>
              <p className={hint}>Blocked in products and the brief, and flagged in copy your Claude writes.</p>
              <textarea
                id="b-words"
                name="words"
                required
                rows={3}
                defaultValue={draft.enforce?.type === "banned_words" ? draft.enforce.words.join("\n") : ""}
                placeholder={"cheap\nluxury\nclean beauty"}
                className="mt-1.5 w-full resize-y rounded-lg border border-line bg-bg px-3 py-2 text-[15px] leading-6 text-body outline-none focus:border-ink-3"
              />
            </div>
          )}
          {enforce === "banned_supplier" && (
            <div className="mt-3">
              <label htmlFor="b-names" className={label}>
                Suppliers, one per line
              </label>
              <textarea
                id="b-names"
                name="names"
                required
                rows={3}
                defaultValue={draft.enforce?.type === "banned_supplier" ? draft.enforce.names.join("\n") : ""}
                className="mt-1.5 w-full resize-y rounded-lg border border-line bg-bg px-3 py-2 text-[15px] leading-6 text-body outline-none focus:border-ink-3"
              />
            </div>
          )}
        </fieldset>
      )}
      {!appliesDirectly && (
        <div>
          <label htmlFor="b-note" className={label}>
            Note for the owner <span className="font-normal text-ink-3">(optional)</span>
          </label>
          <input id="b-note" name="note" maxLength={500} placeholder="Why this change?" className={input} />
        </div>
      )}
      <div className="flex flex-col gap-2 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-between">
        <div aria-live="polite" className="text-[14px]">
          {state.error ? (
            <p role="alert" className="text-danger">
              {state.error}
            </p>
          ) : (
            <p className={state.notice ? "text-ink" : "text-ink-3"}>
              {state.notice ?? (appliesDirectly ? "It applies straight away." : "The owner approves it before it counts.")}
            </p>
          )}
        </div>
        <button type="submit" disabled={pending} className={submit}>
          {pending ? "Saving…" : !appliesDirectly ? "Send for approval" : beliefId ? "Save changes" : "Add belief"}
        </button>
      </div>
    </form>
  );
}

/** Turn a belief off or back on. Off keeps it and its history; agents stop seeing it and policy stops enforcing it. */
export function SwitchBelief({ brandId, beliefId, version, active, enforced, appliesDirectly }: { brandId: string; beliefId: string; version: number; active: boolean; enforced: boolean; appliesDirectly: boolean }) {
  const [state, action, pending] = useActionState(switchBeliefAction, initial);
  const [confirming, setConfirming] = useState(false);
  if (state.notice) return <p className="text-[14px] text-ink">{state.notice}</p>;
  const verb = active ? "Turn off" : "Turn back on";
  if (active && !confirming) {
    return (
      <button type="button" onClick={() => setConfirming(true)} className="press h-9 rounded-full border border-line px-4 text-[14px] font-medium text-ink hover:border-ink-3">
        {appliesDirectly ? verb : "Ask to turn off"}
      </button>
    );
  }
  return (
    <form action={action} className="flex flex-col gap-2 sm:flex-row sm:items-center">
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="beliefId" value={beliefId} />
      <input type="hidden" name="baseVersion" value={version} />
      <input type="hidden" name="active" value={String(!active)} />
      {active && (
        <p className="text-[14px] text-ink-2">
          Agents stop following it{enforced ? " and nothing is blocked by it any more" : ""}. It stays in the history.
        </p>
      )}
      <div className="flex gap-2">
        {active && (
          <button type="button" onClick={() => setConfirming(false)} className="press h-9 rounded-full border border-line px-4 text-[14px] font-medium text-ink hover:border-ink-3">
            Cancel
          </button>
        )}
        <button type="submit" disabled={pending} className="press h-9 shrink-0 rounded-full bg-ink px-4 text-[14px] font-medium text-bg disabled:opacity-60">
          {pending ? "Saving…" : appliesDirectly ? verb : active ? "Send request" : "Ask to turn back on"}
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
