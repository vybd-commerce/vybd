"use client";

import { useState } from "react";

/** Copies a value and says so for two seconds. */
export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        await navigator.clipboard.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
      className="press h-8 shrink-0 rounded-full border border-line px-3 text-[13px] font-medium text-ink hover:border-ink-3"
    >
      <span aria-live="polite">{copied ? "Copied" : label}</span>
    </button>
  );
}
