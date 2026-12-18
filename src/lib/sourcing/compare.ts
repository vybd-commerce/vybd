import { bannedWordsIn } from "@/lib/policy";

/**
 * Comparing supplier candidates in plain arithmetic and rules: no model. The person's Claude finds the candidates;
 * this keeps out banned suppliers, says what each would cost to start with, and what's still unknown. Pure.
 */

export interface Candidate {
  name: string;
  website?: string | null;
  location?: string | null;
  /** Price per unit at the minimum order, in `currency`. */
  unitPrice?: number | null;
  currency?: string | null;
  minOrderQuantity?: number | null;
  leadTimeDays?: number | null;
  sampleCost?: number | null;
  certifications?: string | null;
  notes?: string | null;
}

export interface Targets {
  /** How many units the brand wants to order first. */
  targetUnits?: number | null;
  /** The most it can pay per unit (from a price plan). */
  targetUnitCost?: number | null;
  /** The longest it can wait, in days. */
  maxLeadTimeDays?: number | null;
}

export interface Compared {
  name: string;
  /** Unit price × minimum order: the cash the first order ties up, before freight. */
  firstOrderCash?: number;
  /** Breaks a brand rule: never propose this one. */
  problems: string[];
  /** Worth weighing. */
  flags: string[];
  /** Not known yet: ask in the request for quote. */
  missing: string[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (n: number) => n.toLocaleString("en-US");

export function compareCandidates(cands: Candidate[], t: Targets, rules: { bannedSuppliers: string[]; knownSuppliers?: string[] }): Compared[] {
  const known = new Set((rules.knownSuppliers ?? []).map((n) => n.trim().toLowerCase()));
  const out = cands.map((c) => {
    const problems: string[] = [];
    const flags: string[] = [];
    const missing: string[] = [];
    const banned = bannedWordsIn(c.name, rules.bannedSuppliers);
    if (banned.length) problems.push(`${banned[0]} is on the brand's banned supplier list`);
    if (known.has(c.name.trim().toLowerCase())) flags.push("Already in the brand's supplier records");
    if (c.currency && c.currency.toUpperCase() !== "USD") flags.push(`Prices in ${c.currency.toUpperCase()}: convert before comparing`);

    if (c.unitPrice == null) missing.push("unit price");
    else if (t.targetUnitCost != null && c.unitPrice > t.targetUnitCost) flags.push(`Unit price ${c.unitPrice} is over the ${t.targetUnitCost} target`);
    if (c.minOrderQuantity == null) missing.push("minimum order");
    else if (t.targetUnits != null && c.minOrderQuantity > t.targetUnits) flags.push(`Minimum order ${num(c.minOrderQuantity)} is over the ${num(t.targetUnits)} you want to start with`);
    if (c.leadTimeDays == null) missing.push("lead time");
    else if (t.maxLeadTimeDays != null && c.leadTimeDays > t.maxLeadTimeDays) flags.push(`${c.leadTimeDays}-day lead time is longer than the ${t.maxLeadTimeDays} days you have`);
    if (c.sampleCost == null) missing.push("samples");
    if (!c.website) missing.push("website");

    const firstOrderCash = c.unitPrice != null && c.minOrderQuantity != null ? r2(c.unitPrice * c.minOrderQuantity) : undefined;
    return { name: c.name, ...(firstOrderCash != null ? { firstOrderCash } : {}), problems, flags, missing };
  });
  // Usable ones first, then fewest concerns, then least cash to start.
  return out.sort(
    (a, b) =>
      a.problems.length - b.problems.length ||
      a.flags.length + a.missing.length - (b.flags.length + b.missing.length) ||
      (a.firstOrderCash ?? Infinity) - (b.firstOrderCash ?? Infinity),
  );
}
