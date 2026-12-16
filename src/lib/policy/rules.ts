import { z } from "zod";
import type { ProposedAction } from "@/lib/contracts";

/**
 * Deterministic hard rules: they check structured data and can block. Judged rules ("sounds like us")
 * are checked by a model and only flag; they arrive with M3 in Phase 1.
 * A rule's check lives in beliefs.check; add a type here and to RULE_CHECK to support a new one.
 */

export const RULE_CHECK = z.discriminatedUnion("type", [
  z.object({ type: z.literal("price_floor"), minCents: z.number().int().positive() }),
  z.object({ type: z.literal("banned_supplier"), names: z.array(z.string().min(1)).min(1) }),
]);
export type RuleCheck = z.infer<typeof RULE_CHECK>;
export type HardRule = { id: string; text: string; check: RuleCheck };

/** "$40", "40.00", "USD 39.5", 40 → cents. Null when there's no readable amount. */
export function parseMoneyCents(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) : null;
  if (typeof v !== "string") return null;
  const m = v.replace(/,/g, "").match(/-?\d+(\.\d+)?/);
  return m ? Math.round(Number(m[0]) * 100) : null;
}

/**
 * A value the action sets for `key`, in any of the shapes tools use: input[key], a fields object
 * (update_brief: { fields: { price } }), or a field/value pair. A rule that can't see the value can't enforce it,
 * so every new input shape needs a case in evals/policy/cases.ts.
 */
function valueFor(input: Record<string, unknown>, key: string): unknown {
  if (key in input) return input[key];
  const fields = input.fields;
  if (fields && typeof fields === "object" && !Array.isArray(fields) && key in fields) return (fields as Record<string, unknown>)[key];
  if (input.field === key) return input.value;
  return undefined;
}

/** Returns why the action breaks the rule, or null if it doesn't. */
export function violates(rule: RuleCheck, action: ProposedAction): string | null {
  switch (rule.type) {
    case "price_floor": {
      const raw = valueFor(action.input, "price");
      if (raw === undefined) return null;
      const cents = parseMoneyCents(raw);
      // A price we can't read can't be shown to respect the floor.
      if (cents === null) return `Price "${String(raw)}" isn't a readable amount, so the price floor can't be checked`;
      return cents < rule.minCents ? `Price ${(cents / 100).toFixed(2)} is under the floor of ${(rule.minCents / 100).toFixed(2)}` : null;
    }
    case "banned_supplier": {
      const raw = valueFor(action.input, "supplier");
      if (typeof raw !== "string") return null;
      const name = raw.trim().toLowerCase();
      const hit = rule.names.find((n) => n.trim().toLowerCase() === name);
      return hit ? `${hit} is on the banned supplier list` : null;
    }
  }
}
