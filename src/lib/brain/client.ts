import "server-only";
import { createHmac } from "node:crypto";
import type { z } from "zod";
import { AskResponse, EventResults, LinkResponse, SearchResponse, type MemoryScope, type RecordEvent } from "./contract";

/**
 * The app's side of vybd-brain's memory API (its CONTRACT.md). Every call is signed with BRAIN_MEMORY_SECRET, the
 * brain's MEMORY_SECRET. Without BRAIN_URL and the secret the brain is off: nothing is sent and reads return null.
 */
export interface BrainClient {
  link(business: string, body: { name: string; brands: { id: string; name: string }[] }): Promise<z.infer<typeof LinkResponse>>;
  events(events: RecordEvent[]): Promise<z.infer<typeof EventResults>>;
  search(scope: MemoryScope & { query: string; k?: number }): Promise<z.infer<typeof SearchResponse>>;
  ask(scope: MemoryScope & { question: string }): Promise<z.infer<typeof AskResponse>>;
}

export class BrainError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

/** `sha256=<hex hmac-sha256(secret, timestamp + "." + body)>` (CONTRACT.md §3). */
export function signBrain(secret: string, timestamp: string, body: string) {
  return "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

function realClient(base: string, secret: string): BrainClient {
  async function call<T extends z.ZodType>(method: string, path: string, body: unknown, out: T): Promise<z.infer<T>> {
    const raw = JSON.stringify(body);
    const ts = String(Math.floor(Date.now() / 1000));
    const res = await fetch(`${base.replace(/\/$/, "")}/v1/memory${path}`, {
      method,
      headers: { "content-type": "application/json", "x-vybd-timestamp": ts, "x-vybd-signature": signBrain(secret, ts, raw) },
      body: raw,
      signal: AbortSignal.timeout(60_000),
    });
    const json = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
    if (!res.ok) throw new BrainError(res.status, json?.error ?? "error", json?.message ?? `vybd-brain answered ${res.status}`);
    return out.parse(json);
  }
  const scoped = (s: MemoryScope) => ({ business: s.business, ...(s.brand && { brand: s.brand }), ...(s.sources && { sources: s.sources }), audience: "team" });
  return {
    link: (business, body) => call("PUT", `/businesses/${encodeURIComponent(business)}`, body, LinkResponse),
    events: (events) => call("POST", "/events", { events }, EventResults),
    search: (s) => call("POST", "/search", { ...scoped(s), query: s.query, ...(s.k && { k: s.k }) }, SearchResponse),
    ask: (s) => call("POST", "/ask", { ...scoped(s), question: s.question }, AskResponse),
  };
}

let override: BrainClient | null | undefined;

/** The brain client, or null when the brain isn't configured. */
export function brain(): BrainClient | null {
  if (override !== undefined) return override;
  const url = process.env.BRAIN_URL;
  const secret = process.env.BRAIN_MEMORY_SECRET;
  return url && secret ? realClient(url, secret) : null;
}

/** Tests: use a fake brain (or null for "off"); undefined goes back to the environment. */
export function setBrainClient(c: BrainClient | null | undefined) {
  override = c;
}
