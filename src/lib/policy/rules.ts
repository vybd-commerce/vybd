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
  z.object({ type: z.literal("banned_words"), words: z.array(z.string().min(1)).min(1) }),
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

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** "the 3 oz variant", from its options, else its SKU, else its place in the list. */
function variantName(v: unknown, n: number) {
  const o = (v ?? {}) as { options?: unknown; sku?: unknown };
  const opts = Array.isArray(o.options) ? o.options.filter((x) => typeof x === "string" && x.trim()).join(" / ") : "";
  if (opts) return `the ${opts} variant`;
  if (typeof o.sku === "string" && o.sku.trim()) return `variant ${o.sku.trim()}`;
  return `variant ${n + 1}`;
}

const SUPPLIER_TOOLS = new Set(["create_supplier", "update_supplier"]);
/** Where the brand's own words live: banned words are blocked here, and flagged in copy by the copy checks. */
const BRAND_COPY_TOOLS = new Set(["create_product", "update_product", "update_brief", "propose_brief_edit"]);

/** Every string in a value, however deep. */
function stringsIn(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) stringsIn(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) stringsIn(x, out);
  return out;
}

/** The banned words or phrases that appear in a text, as whole words, any case. */
export function bannedWordsIn(text: string, words: string[]): string[] {
  const plain = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  return words.filter((w) => {
    const p = w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    return p.length > 0 && plain.includes(` ${p} `);
  });
}

/** Returns why the action breaks the rule, or null if it doesn't. */
export function violates(rule: RuleCheck, action: ProposedAction): string | null {
  switch (rule.type) {
    case "price_floor": {
      // Product records price each variant; every variant sent must respect the floor.
      const variants = action.input.variants;
      if (Array.isArray(variants)) {
        for (const [n, v] of variants.entries()) {
          const raw = (v as Record<string, unknown> | null)?.price;
          if (raw === undefined) continue;
          const cents = parseMoneyCents(raw);
          const name = variantName(v, n);
          if (cents === null) return `The price of ${name}, "${String(raw)}", isn't a readable amount, so the price floor can't be checked`;
          if (cents < rule.minCents) return `${cap(name)} is priced ${(cents / 100).toFixed(2)}, under the floor of ${(rule.minCents / 100).toFixed(2)}`;
        }
      }
      const raw = valueFor(action.input, "price");
      if (raw === undefined) return null;
      const cents = parseMoneyCents(raw);
      // A price we can't read can't be shown to respect the floor.
      if (cents === null) return `Price "${String(raw)}" isn't a readable amount, so the price floor can't be checked`;
      return cents < rule.minCents ? `Price ${(cents / 100).toFixed(2)} is under the floor of ${(rule.minCents / 100).toFixed(2)}` : null;
    }
    case "banned_supplier": {
      // The supplier tools name the supplier itself; elsewhere it's a "supplier" field. Links from a product to a
      // supplier are by id, so the product store checks those against the same rules.
      const raw = SUPPLIER_TOOLS.has(action.tool) ? action.input.name : valueFor(action.input, "supplier");
      if (typeof raw !== "string") return null;
      const name = raw.trim().toLowerCase();
      const hit = rule.names.find((n) => n.trim().toLowerCase() === name);
      return hit ? `${hit} is on the banned supplier list` : null;
    }
    case "banned_words": {
      if (!BRAND_COPY_TOOLS.has(action.tool)) return null;
      const hits = bannedWordsIn(stringsIn(action.input).join("\n"), rule.words);
      return hits.length ? `Uses ${hits.map((w) => `"${w}"`).join(", ")}, which the brand never says` : null;
    }
  }
}
