import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { schema, type Tx } from "@/db";

/**
 * The Brand Brief: the brand's core summary, versioned. Field set borrowed from vybd-agent.
 * Every edit writes a new version with its source; nothing is overwritten.
 */
export const BRIEF_FIELDS = [
  "oneLiner",
  "customer",
  "problem",
  "alternative",
  "positioning",
  "competitors",
  "price",
  "channels",
  "goals",
  "nameDirections",
  "openQuestions",
] as const;
export type BriefFieldKey = (typeof BRIEF_FIELDS)[number];

export const briefFieldsSchema = z
  .object({
    oneLiner: z.string().max(300).describe("One sentence: what the brand sells and to whom."),
    customer: z.string().max(2000).describe("Who buys it. Be specific about the person and situation."),
    problem: z.string().max(2000).describe("The problem or desire the product addresses."),
    alternative: z.string().max(2000).describe("What the customer uses or does today instead."),
    positioning: z.string().max(2000).describe("How it is different from what the customer buys today."),
    competitors: z.array(z.string().max(200)).max(30).describe("Named brands the customer would compare it with."),
    price: z.string().max(200).describe("Target retail price or range, e.g. '$38 per kit'."),
    channels: z.array(z.string().max(200)).max(20).describe("Where it will sell, e.g. ['Shopify store', 'Amazon']."),
    goals: z.string().max(2000).describe("What the founder wants from the next 3 to 6 months."),
    nameDirections: z.array(z.string().max(200)).max(30).describe("Candidate brand names or naming directions."),
    openQuestions: z.array(z.string().max(500)).max(30).describe("Unresolved questions to come back to."),
  })
  .partial()
  .strict();
export type BriefFields = z.infer<typeof briefFieldsSchema>;

export const BRIEF_LABELS: Record<BriefFieldKey, string> = {
  oneLiner: "One-liner",
  customer: "Customer",
  problem: "Problem",
  alternative: "What they use today",
  positioning: "Positioning",
  competitors: "Competitors",
  price: "Price",
  channels: "Channels",
  goals: "Goals",
  nameDirections: "Name directions",
  openQuestions: "Open questions",
};

/** The fields a brief needs before the agent can do useful work with it. */
export const REQUIRED_FOR_USABLE: BriefFieldKey[] = ["oneLiner", "customer", "positioning"];

export const isFilled = (v: unknown) => (Array.isArray(v) ? v.length > 0 : typeof v === "string" && v.trim().length > 0);

export function missingFields(fields: BriefFields): BriefFieldKey[] {
  return BRIEF_FIELDS.filter((k) => !isFilled(fields[k]));
}

export const isUsable = (fields: BriefFields) => REQUIRED_FOR_USABLE.every((k) => isFilled(fields[k]));

export type BriefChange = { field: BriefFieldKey; from: unknown; to: unknown };

/** Apply a patch. An empty string or empty array clears a field; unchanged values are skipped. */
export function mergeBrief(current: BriefFields, patch: BriefFields): { fields: BriefFields; changes: BriefChange[] } {
  const fields: BriefFields = { ...current };
  const changes: BriefChange[] = [];
  for (const key of BRIEF_FIELDS) {
    if (!(key in patch) || patch[key] === undefined) continue;
    const next = patch[key];
    const prev = current[key];
    if (JSON.stringify(prev ?? null) === JSON.stringify(isFilled(next) ? next : null)) continue;
    changes.push({ field: key, from: prev ?? null, to: isFilled(next) ? next : null });
    if (isFilled(next)) (fields as Record<string, unknown>)[key] = next;
    else delete fields[key];
  }
  return { fields, changes };
}

export type BriefVersion = typeof schema.briefVersions.$inferSelect & { fields: BriefFields };

/** Stored fields, keeping each valid field and dropping only ones that no longer fit the schema. */
function cleanFields(raw: Record<string, unknown>): BriefFields {
  const shape = briefFieldsSchema.shape;
  const out: Record<string, unknown> = {};
  for (const key of BRIEF_FIELDS) {
    if (key in raw && shape[key].safeParse(raw[key]).success) out[key] = raw[key];
  }
  return out as BriefFields;
}

/** The latest brief, or a given version. Every brand has version 1 from creation. */
export async function getBrief(tx: Tx, brandId: string, version?: number): Promise<BriefVersion | null> {
  const where = version
    ? and(eq(schema.briefVersions.brandId, brandId), eq(schema.briefVersions.version, version))
    : eq(schema.briefVersions.brandId, brandId);
  const [row] = await tx.select().from(schema.briefVersions).where(where).orderBy(desc(schema.briefVersions.version)).limit(1);
  return row ? { ...row, fields: cleanFields(row.fields) } : null;
}
