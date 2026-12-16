"use client";

import { useActionState, useEffect, useRef } from "react";
import { sendMessage, type FormState } from "@/app/brands/actions";

interface ComposerProps {
  brandId: string;
  agentId: string;
  conversationId: string | null;
  /** Starters shown on an empty chat; one click fills the box. */
  suggestions?: string[];
  /** The agent is still working on the last message. */
  busy?: boolean;
}

export function Composer({ brandId, agentId, conversationId, suggestions = [], busy = false }: ComposerProps) {
  const [state, action, pending] = useActionState<FormState, FormData>(sendMessage, { error: null });
  const box = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);

  // Clear the box once the message is sent.
  useEffect(() => {
    if (!pending && !state.error && box.current) {
      box.current.value = "";
      fit();
    }
  }, [pending, state]);

  function fit() {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }

  const disabled = pending || busy;
  return (
    <div className="mx-auto w-full max-w-[720px] px-4 pb-4 md:px-6 md:pb-6">
      {suggestions.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-2">
          {suggestions.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => {
                if (!box.current) return;
                box.current.value = s;
                fit();
                box.current.focus();
              }}
              className="press rounded-full border border-line bg-bg px-3 py-1.5 text-[13px] text-ink-2 hover:border-focus hover:text-ink"
            >
              {s}
            </button>
          ))}
        </div>
      )}
      <form ref={form} action={action} className="rounded-2xl border border-line bg-bg shadow-[0_1px_3px_rgb(15_27_51/0.06)] focus-within:border-focus">
        <input type="hidden" name="brandId" value={brandId} />
        <input type="hidden" name="agentId" value={agentId} />
        <input type="hidden" name="conversationId" value={conversationId ?? ""} />
        <label htmlFor="message" className="sr-only">
          Message your brand agent
        </label>
        <textarea
          ref={box}
          id="message"
          name="message"
          rows={1}
          required
          maxLength={8000}
          placeholder={busy ? "Your agent is working…" : "Message your brand agent"}
          onInput={fit}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (!disabled) form.current?.requestSubmit();
            }
          }}
          className="block max-h-[200px] w-full resize-none bg-transparent px-4 pt-3 text-[15px] leading-6 outline-none placeholder:text-ink-3 focus-visible:outline-none"
        />
        <div className="flex items-center justify-between gap-3 px-3 pb-3 pt-1">
          <span className="pl-1 text-[12px] text-ink-3">Changes to your brand wait for your approval.</span>
          <button
            type="submit"
            disabled={disabled}
            aria-label="Send"
            className="press flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-subtle disabled:text-ink-3"
          >
            <svg aria-hidden viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
            </svg>
          </button>
        </div>
      </form>
      {state.error && (
        <p role="alert" className="mt-2 text-[13px] text-danger">
          {state.error}
        </p>
      )}
    </div>
  );
}
