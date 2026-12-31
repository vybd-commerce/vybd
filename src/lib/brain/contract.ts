import { z } from "zod";
import { BRIEF_FIELDS } from "@/lib/knowledge";

/**
 * The app's copy of vybd-brain's CONTRACT.md (memory layer, v1). The brain's JSON Schemas in its
 * contract/json-schema are the source of truth; tests/brain.test.ts checks these against the copies in
 * src/lib/brain/json-schema.
 */
export const RECORD_TYPES = ["brief", "belief", "knowledge", "product"] as const;
export type RecordType = (typeof RECORD_TYPES)[number];

export const MAX_EVENTS = 100;
/** The brain refuses bodies over 1 MB; leave room for the envelope. */
export const MAX_BATCH_BYTES = 900_000;

export type RecordEvent = {
  id: string;
  business: string;
  brand: string;
  record: { type: RecordType; id: string; version: number };
  op: "upsert" | "delete";
  at: string;
  author: string;
  data?: Record<string, unknown>;
};

export const EventResult = z.object({
  id: z.string(),
  status: z.enum(["applied", "duplicate", "stale", "unknown_space", "rejected"]),
  error: z.string().optional(),
});
export const EventResults = z.object({ results: z.array(EventResult) });

export const LinkResponse = z.object({ business: z.string(), brands: z.array(z.string()) });

export const MemorySource = z.union([
  z.object({ kind: z.literal("record"), type: z.enum(RECORD_TYPES), id: z.string(), version: z.number(), title: z.string().optional() }),
  z.object({ kind: z.literal("team_chat"), author: z.string().optional(), at: z.string() }),
]);
export type MemorySource = z.infer<typeof MemorySource>;

export const SearchResponse = z.object({
  results: z.array(z.object({ text: z.string(), kind: z.string(), section: z.string(), score: z.number().optional(), source: MemorySource })),
});
export const AskResponse = z.object({ answer: z.string(), sources: z.array(MemorySource) });

export type MemoryScope = { business: string; brand?: string; sources?: ("records" | "team_chat")[] };

const LIST_FIELDS = new Set<string>(["competitors", "channels", "nameDirections", "openQuestions"]);

/**
 * A brief version's fields as the brain accepts them: known fields only, strings trimmed and capped, lists of
 * non-empty strings. Old or hand-edited versions can hold anything, and one stray key must not lose the brief.
 */
export function briefData(fields: unknown): { fields: Record<string, string | string[]> } {
  const src = (fields && typeof fields === "object" ? fields : {}) as Record<string, unknown>;
  const out: Record<string, string | string[]> = {};
  for (const key of BRIEF_FIELDS) {
    const v = src[key];
    if (LIST_FIELDS.has(key)) {
      const items = (Array.isArray(v) ? v : typeof v === "string" ? [v] : [])
        .filter((x): x is string => typeof x === "string")
        .map((x) => x.trim().slice(0, 200))
        .filter(Boolean)
        .slice(0, 30);
      if (items.length) out[key] = items;
    } else if (typeof v === "string" || typeof v === "number") {
      const s = String(v).trim().slice(0, 2000);
      if (s) out[key] = s;
    }
  }
  return { fields: out };
}
