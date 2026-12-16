"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";

type LiveStatus = "connecting" | "live" | "offline";
const LiveContext = createContext<LiveStatus>("connecting");

/**
 * Keeps the open page current: one connection to the brand's event feed per tab, and on each event the page's
 * server data is read again. Several events in a burst cause one refresh.
 */
export function LiveProvider({ brandId, children }: { brandId: string; children: ReactNode }) {
  const router = useRouter();
  const [status, setStatus] = useState<LiveStatus>("connecting");

  useEffect(() => {
    const source = new EventSource(`/api/brands/${brandId}/events`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    source.addEventListener("ready", () => {
      setStatus("live");
      // Anything that happened while we were reconnecting.
      router.refresh();
    });
    source.addEventListener("change", () => {
      clearTimeout(timer);
      timer = setTimeout(() => router.refresh(), 120);
    });
    // EventSource reconnects by itself; until it does, say so.
    source.onerror = () => setStatus(source.readyState === EventSource.CLOSED ? "offline" : "connecting");
    return () => {
      clearTimeout(timer);
      source.close();
    };
  }, [brandId, router]);

  return <LiveContext.Provider value={status}>{children}</LiveContext.Provider>;
}

export function LiveStatus() {
  const status = useContext(LiveContext);
  const label = status === "live" ? "Live" : status === "connecting" ? "Connecting" : "Offline";
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-3" role="status" data-live={status}>
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${status === "live" ? "bg-accent" : status === "connecting" ? "bg-ink-3" : "bg-danger"}`} />
      {label}
    </span>
  );
}
