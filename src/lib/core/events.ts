import "server-only";
import { sql as dsql } from "drizzle-orm";
import { listenSql, type Tx } from "@/db";
import type { DomainEvent } from "@/lib/contracts";

/**
 * Live events over Postgres NOTIFY. pg_notify inside a transaction is delivered only when it commits,
 * so a rolled-back change never announces itself. Payloads carry references, not content (NOTIFY caps at 8 kB).
 */
export const EVENTS_CHANNEL = "vybd_events";

export async function emit(tx: Tx, event: Omit<DomainEvent, "at">) {
  const full: DomainEvent = { ...event, at: new Date().toISOString() };
  const payload = JSON.stringify(full);
  if (payload.length > 7900) throw new Error(`Event ${event.name} payload too large: send ids, not content`);
  await tx.execute(dsql`select pg_notify(${EVENTS_CHANNEL}, ${payload})`);
}

type Listener = (e: DomainEvent) => void;
const listeners = new Map<string, Set<Listener>>();
let listening: Promise<unknown> | null = null;

/** Subscribe to one brand's events. One LISTEN connection per process serves every subscriber. */
export function subscribe(brandId: string, onEvent: Listener): () => void {
  if (!listening) {
    listening = listenSql.listen(EVENTS_CHANNEL, (raw) => {
      let e: DomainEvent;
      try {
        e = JSON.parse(raw);
      } catch {
        return;
      }
      listeners.get(e.brandId)?.forEach((l) => l(e));
    });
  }
  const set = listeners.get(brandId) ?? new Set<Listener>();
  set.add(onEvent);
  listeners.set(brandId, set);
  return () => {
    set.delete(onEvent);
    if (!set.size) listeners.delete(brandId);
  };
}

/** Resolves once the LISTEN connection is up (tests, and SSE handlers that must not miss the first event). */
export async function listeningReady() {
  await listening;
}
