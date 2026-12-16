"use client";

import { useEffect, useRef, useState } from "react";

/** Keeps the newest message in view as messages arrive. */
export function ScrollToEnd({ count }: { count: number }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [count]);
  return <div ref={end} aria-hidden />;
}

/** A brief value that washes mint for a moment when it changes, so an approved edit is easy to spot. */
export function BriefValue({ value }: { value: string | null }) {
  const previous = useRef(value);
  const [flash, setFlash] = useState(0);
  useEffect(() => {
    if (previous.current !== value) {
      previous.current = value;
      setFlash((n) => n + 1);
    }
  }, [value]);
  return (
    <dd key={flash} className={`-mx-2 mt-0.5 rounded-md px-2 py-0.5 ${flash ? "brief-flash" : ""} ${value ? "text-body" : "text-ink-3"}`}>
      {value ?? "Not set yet"}
    </dd>
  );
}
