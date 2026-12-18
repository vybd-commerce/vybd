import { bannedWordsIn } from "@/lib/policy";

/**
 * Server checks on a piece of copy. Code checks what code can: banned words, prices against the floor and the
 * product list, banned suppliers, offers and length. Tone ("sounds like us") is judged by the person's Claude
 * against the voice rules, never here. Pure, so it's tested without a database.
 */

/** rfq: a request for quote to a supplier (draft_rfq). It talks costs, not selling prices, so prices aren't checked. */
export const COPY_CHANNELS = ["ad", "post", "email", "landing", "rfq", "other"] as const;
export type CopyChannel = (typeof COPY_CHANNELS)[number];

/** Unshared drafts nobody has touched are deleted this long after their last change. */
export const DRAFT_KEEP_DAYS = 60;

/** Soft limits per channel: going over is flagged, not blocked. Title is the headline or email subject. */
export const LIMITS: Record<CopyChannel, { title?: number; body?: number; titleName: string }> = {
  ad: { title: 40, body: 125, titleName: "headline" },
  post: { body: 2200, titleName: "title" },
  email: { title: 60, titleName: "subject line" },
  landing: { title: 70, titleName: "headline" },
  rfq: { title: 90, titleName: "subject line" },
  other: { titleName: "title" },
};

export interface CopyRules {
  minCents: number | null;
  bannedWords: string[];
  bannedSuppliers: string[];
  /** Prices the brand's active products sell at, in cents. */
  productPrices: number[];
}

export interface CopyCheck {
  /** No problems: nothing breaks a brand rule. Flags may remain. */
  passed: boolean;
  /** Must be fixed before the copy is used. */
  problems: string[];
  /** Worth a look, but may be fine. */
  flags: string[];
}

const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;

/** Prices written in the copy, in cents: "$42", "$1,200.50", "USD 30". */
export function pricesIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/(?:\$|\bUSD\s?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/gi)) {
    out.push(Number(m[1].replace(/,/g, "")) * 100 + Number((m[2] ?? "0").padEnd(2, "0")));
  }
  return out;
}

const OFFER = /\b(\d{1,2}\s?% off|free shipping|buy one,? get one|bogo|sale ends|limited time)\b/i;

export function checkCopy(channel: CopyChannel, copy: { title?: string | null; body: string }, rules: CopyRules): CopyCheck {
  const text = `${copy.title ?? ""}\n${copy.body}`;
  const problems: string[] = [];
  const flags: string[] = [];

  const words = bannedWordsIn(text, rules.bannedWords);
  if (words.length) problems.push(`Uses ${words.map((w) => `"${w}"`).join(", ")}, which the brand never says`);
  const suppliers = bannedWordsIn(text, rules.bannedSuppliers);
  if (suppliers.length) problems.push(`Names ${suppliers.join(", ")}, a supplier the brand has ruled out`);

  const known = new Set(rules.productPrices);
  const sellingCopy = channel !== "rfq";
  for (const cents of sellingCopy ? [...new Set(pricesIn(text))] : []) {
    if (rules.minCents != null && cents < rules.minCents) problems.push(`Says ${money(cents)}, under the brand's ${money(rules.minCents)} price floor`);
    else if (known.size && !known.has(cents)) flags.push(`${money(cents)} doesn't match any product's price`);
  }

  const offer = sellingCopy && text.match(OFFER);
  if (offer) flags.push(`Makes an offer ("${offer[0]}"): make sure it's real and running`);

  const limit = LIMITS[channel];
  const title = copy.title?.trim() ?? "";
  if (limit.title && title.length > limit.title) flags.push(`The ${limit.titleName} is ${title.length} characters; keep it under ${limit.title}`);
  if (limit.body && copy.body.trim().length > limit.body) flags.push(`The text is ${copy.body.trim().length} characters; over ${limit.body} gets cut off`);

  return { passed: problems.length === 0, problems, flags };
}
