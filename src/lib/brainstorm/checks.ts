/**
 * Server checks on brainstorm ideas. The person's Claude has the ideas; these keep the brand's hard rules (an idea
 * that breaks one isn't saved), skip repeats, and flag what's worth a second thought, like a competitor's name.
 * Pure functions, so they're tested without a database.
 */

export const IDEA_KINDS = ["name", "product", "angle", "tagline", "other"] as const;
export type IdeaKind = (typeof IDEA_KINDS)[number];

/** Ideas nobody shortlisted, in brainstorms never shared, are deleted this long after saving. */
export const IDEA_KEEP_DAYS = 60;
/** At most this many ideas in one brainstorm. */
export const MAX_IDEAS_PER_BRAINSTORM = 200;

/** Lower case, no accents or punctuation, single spaces: "Ember & Oak!" → "ember oak". */
export function normalize(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export interface NewIdea {
  text: string;
  why?: string | null;
  /** Product ideas: price in dollars (or the brand's currency). */
  price?: number | null;
  fit?: number | null;
  fresh?: number | null;
  clear?: number | null;
}

export interface IdeaRules {
  /** The brand's price floor, in cents, if it has one. */
  minCents: number | null;
  bannedSuppliers: string[];
  competitorNames: string[];
}

export type IdeaVerdict =
  | { outcome: "keep"; flags: string[]; priceCents: number | null; scores: { fit: number; fresh: number; clear: number } | null }
  | { outcome: "drop"; reason: string }
  | { outcome: "repeat" };

const LONG: Partial<Record<IdeaKind, number>> = { name: 30, tagline: 70 };
const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
const has = (hay: string, needle: string) => {
  const n = normalize(needle);
  return n.length > 0 && ` ${normalize(hay)} `.includes(` ${n} `);
};

/** Checks one round of ideas against the rules and what's already been thought of (normalized texts). */
export function checkIdeas(kind: IdeaKind, ideas: NewIdea[], rules: IdeaRules, taken: Set<string>): IdeaVerdict[] {
  const seen = new Set(taken);
  return ideas.map((idea) => {
    const key = normalize(idea.text);
    if (!key || seen.has(key)) return { outcome: "repeat" } as const;
    seen.add(key);

    const priceCents = idea.price != null ? Math.round(idea.price * 100) : null;
    if (priceCents != null && rules.minCents != null && priceCents < rules.minCents) {
      return { outcome: "drop", reason: `Priced ${money(priceCents)}, under the brand's ${money(rules.minCents)} price floor` } as const;
    }
    const banned = rules.bannedSuppliers.find((s) => has(`${idea.text} ${idea.why ?? ""}`, s));
    if (banned) return { outcome: "drop", reason: `Names ${banned}, a supplier the brand has ruled out` } as const;

    const flags: string[] = [];
    if (kind === "name" || kind === "tagline") {
      const rival = rules.competitorNames.find((c) => has(idea.text, c) || has(c, idea.text));
      if (rival) flags.push(`Close to a competitor's name: ${rival}`);
    }
    const long = LONG[kind];
    if (long && idea.text.trim().length > long) flags.push(`Long for a ${kind} (over ${long} characters)`);

    const s = [idea.fit, idea.fresh, idea.clear];
    const scores = s.every((n) => n != null) ? { fit: idea.fit!, fresh: idea.fresh!, clear: idea.clear! } : null;
    return { outcome: "keep", flags, priceCents, scores } as const;
  });
}

/** Claude's total, 3 to 15, or null when it didn't score. */
export const totalOf = (scores: { fit: number; fresh: number; clear: number } | null) => (scores ? scores.fit + scores.fresh + scores.clear : null);
