import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { brain, type BrainClient } from "./client";
import { briefData, MAX_BATCH_BYTES, MAX_EVENTS, type RecordEvent, type RecordType } from "./contract";

type Pending = {
  record_type: RecordType;
  record_id: string;
  business_id: string;
  brand_id: string;
  op: "upsert" | "delete";
  version: number;
  fingerprint: string;
  data: Record<string, unknown> | null;
};

/**
 * Which businesses' records go to the brain: BRAIN_SYNC_BUSINESSES is "all" or a comma-separated list of business
 * ids. Unset means none, so linking a business is a decision. The brain runs on free models for now
 * (vybd-brain CONTRACT.md §9): only list businesses whose data may go to them.
 */
export function syncScope(env: Record<string, string | undefined> = process.env): string[] | "all" | null {
  const v = (env.BRAIN_SYNC_BUSINESSES ?? "").trim();
  if (!v) return null;
  if (v === "all") return "all";
  const ids = v.split(",").map((s) => s.trim()).filter((s) => /^[0-9a-f-]{36}$/i.test(s));
  return ids.length ? ids : null;
}

/** Split events into batches the brain accepts: at most 100 events and about 900 kB each. */
export function batches(events: RecordEvent[]): RecordEvent[][] {
  const out: RecordEvent[][] = [];
  let cur: RecordEvent[] = [];
  let size = 0;
  for (const e of events) {
    const n = Buffer.byteLength(JSON.stringify(e));
    if (cur.length && (cur.length >= MAX_EVENTS || size + n > MAX_BATCH_BYTES)) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(e);
    size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

function toEvent(p: Pending, at: string): RecordEvent {
  const e: RecordEvent = {
    id: randomUUID(),
    business: p.business_id,
    brand: p.brand_id,
    record: { type: p.record_type, id: p.record_id, version: p.version },
    op: p.op,
    at,
    author: "Vybd",
  };
  if (p.op === "upsert") e.data = p.record_type === "brief" ? briefData((p.data ?? {}).fields) : (p.data ?? {});
  return e;
}

async function link(client: BrainClient, businessId: string) {
  const [b] = await db.execute<{ name: string; brands: { id: string; name: string }[]; space_id: string | null }>(
    sql`select * from brain_business(${businessId}::uuid)`,
  );
  if (!b) return false;
  await client.link(businessId, { name: b.name, brands: b.brands });
  if (!b.space_id) await db.execute(sql`select brain_business_linked(${businessId}::uuid)`);
  return true;
}

export type SyncResult = { sent: number; applied: number; rejected: number; failed: number };

/**
 * Send the brain every brand record it doesn't have, or has an older copy of (CONTRACT.md §4). Runs from the
 * worker's sweep every minute; the first pass for a business is its backfill. Safe to repeat and to interrupt:
 * a record is marked only after the brain answers for it.
 */
export async function syncBrain(opts: { client?: BrainClient | null; scope?: string[] | "all" | null; maxRounds?: number } = {}): Promise<SyncResult> {
  const client = opts.client === undefined ? brain() : opts.client;
  const scope = opts.scope === undefined ? syncScope() : opts.scope;
  const result: SyncResult = { sent: 0, applied: 0, rejected: 0, failed: 0 };
  if (!client || !scope) return result;
  const businesses = scope === "all" ? null : scope;

  for (let round = 0; round < (opts.maxRounds ?? 5); round++) {
    const pending = await db.execute<Pending>(
      sql`select * from brain_sync_pending(${businesses ? sql`${`{${businesses.join(",")}}`}::uuid[]` : sql`null::uuid[]`}, 200)`,
    );
    if (!pending.length) break;
    const byBusiness = new Map<string, Pending[]>();
    for (const p of pending) byBusiness.set(p.business_id, [...(byBusiness.get(p.business_id) ?? []), p]);

    let progressed = false;
    for (const [businessId, rows] of byBusiness) {
      try {
        if (!(await link(client, businessId))) continue;
      } catch (err) {
        console.warn(`[brain] couldn't link business ${businessId} yet`, (err as Error).message);
        result.failed += rows.length;
        continue;
      }
      const at = new Date().toISOString();
      const events = rows.map((p) => toEvent(p, at));
      const byEvent = new Map(events.map((e, i) => [e.id, rows[i]]));
      for (const batch of batches(events)) {
        let answer;
        try {
          answer = await client.events(batch);
        } catch (err) {
          console.warn(`[brain] couldn't send ${batch.length} records for business ${businessId} yet`, (err as Error).message);
          result.failed += batch.length;
          continue;
        }
        result.sent += batch.length;
        for (const r of answer.results) {
          const p = byEvent.get(r.id);
          if (!p) continue;
          if (r.status === "unknown_space") {
            result.failed++;
            continue;
          }
          if (r.status === "rejected") {
            result.rejected++;
            console.warn(`[brain] ${p.record_type} ${p.record_id} rejected: ${r.error ?? "no reason"}`);
          } else result.applied++;
          await db.execute(
            sql`select brain_sync_mark(${p.record_type}, ${p.record_id}::uuid, ${p.business_id}::uuid, ${p.brand_id}::uuid, ${p.fingerprint}, ${p.version})`,
          );
          progressed = true;
        }
      }
    }
    if (!progressed) break;
  }
  return result;
}
