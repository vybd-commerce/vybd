import "server-only";
import type { PageResult } from "./fetch-page";

/**
 * The automatic checks a research claim passes before it can go to the brand (status doc, "How research reaches the
 * brain"). Pure functions over the claims, the pages and what the brain already holds; no model, no tokens.
 *
 * - quote: the exact words are on the linked page (a page that can't be loaded doesn't pass);
 * - fresh: within its shelf life (prices 30 days, anything else a year);
 * - sources: how many independent websites back the same numbers;
 * - duplicate: the brain already holds it (doesn't pass); clash: the brain says something else (passes, flagged).
 * A claim that passes but is a price, a clash, or single-source needs a teammate's second look.
 */

export const RESEARCH_KINDS = ["competitors"] as const;
export type ResearchKind = (typeof RESEARCH_KINDS)[number];

export const COMPETITOR_FIELDS = ["website", "price", "product", "positioning", "channel", "reviews", "other"] as const;
export type CompetitorField = (typeof COMPETITOR_FIELDS)[number];

/** Days a claim stays usable, counted from its source date (or from when the quote was found). */
export const SHELF_LIFE_DAYS: Record<string, number> = { price: 30 };
const DEFAULT_SHELF_LIFE = 365;
export const shelfLifeOf = (field: string) => SHELF_LIFE_DAYS[field] ?? DEFAULT_SHELF_LIFE;

/** A person's saved claims are deleted this many days after saving if never sent to the owner... */
export const UNSENT_CLAIM_DAYS = 60;
/** ...and this many days after the owner decided without them (rejected, or left out of a batch). */
export const DECLINED_CLAIM_DAYS = 30;

/** Fields whose claims always get a teammate's second look. */
const SECOND_LOOK_FIELDS = new Set(["price"]);
/** Fields where the brain holding a different value is a clash, not just another fact. */
const ONE_VALUE_FIELDS = new Set(["website"]);

export interface ClaimToCheck {
  id: string;
  subject: string;
  field: string;
  claim: string;
  sourceUrl: string | null;
  quote: string | null;
  sourceDate: string | null;
}

export interface BrainFact {
  subject: string;
  field: string;
  claim: string;
}

export interface CheckResult {
  passed: boolean;
  /** What stops it passing, in words Claude can act on. Empty when it passed. */
  problems: string[];
  quoteFound: boolean | null;
  /** Independent websites backing the same numbers. */
  sources: number;
  /** What the brain already says that differs. */
  clashesWith: string[];
  needsSecondLook: boolean;
  checkedAt: string;
}

/** Lower case, accents off, words and numbers only: so punctuation, curly quotes and spacing don't matter. */
export function normalize(text: string): string {
  return ` ${text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/(\d),(\d{3})/g, "$1$2")
    .replace(/[^a-z0-9.]+/g, " ")
    .replace(/(?<!\d)\.|\.(?!\d)/g, " ")
    .replace(/\s+/g, " ")
    .trim()} `;
}

export function quoteOnPage(pageText: string, quote: string): boolean {
  const q = normalize(quote);
  return q.trim().length > 0 && normalize(pageText).includes(q);
}

/** The numbers in a claim, sorted: "8 oz for $36.00" → ["36", "8"]. Claims with the same numbers back each other. */
export function numbersOf(text: string): string[] {
  return [...new Set((text.replace(/(\d),(\d{3})/g, "$1$2").match(/\d+(?:\.\d+)?/g) ?? []).map((n) => String(Number(n))))].sort();
}

/** The website a link belongs to, without www, so two pages on one site count once. */
export function siteOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

const daysBetween = (from: string, to: Date) => (to.getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000;
const key = (subject: string, field: string) => `${subject.trim().toLowerCase()}\u0000${field}`;

/**
 * Checks claims together, so claims from different websites can back each other. `pages` holds the loaded page for
 * every link (see fetchPage); `brain` what the brand already holds about the same subjects.
 */
export function checkClaims(claims: ClaimToCheck[], pages: Map<string, PageResult>, brain: BrainFact[], now = new Date()): Map<string, CheckResult> {
  const quoteFound = new Map<string, boolean | null>();
  for (const c of claims) {
    if (!c.sourceUrl || !c.quote?.trim()) quoteFound.set(c.id, null);
    else {
      const page = pages.get(c.sourceUrl);
      quoteFound.set(c.id, page?.ok ? quoteOnPage(page.text, c.quote) : null);
    }
  }

  const results = new Map<string, CheckResult>();
  for (const c of claims) {
    const problems: string[] = [];
    const found = quoteFound.get(c.id) ?? null;
    if (!c.sourceUrl) problems.push("No source link: add the page it came from.");
    else if (!c.quote?.trim()) problems.push("No quote: add the exact words on the page that support it.");
    else {
      const page = pages.get(c.sourceUrl);
      if (page && !page.ok && page.blocked)
        problems.push(`Couldn't check it: ${page.reason}. The claim may well be right: find another page that says it (the brand's own site, another store, press).`);
      else if (!page?.ok) problems.push(`Couldn't check the source: ${page?.reason ?? "the page wasn't loaded"}. Check the link, or use another page that says it.`);
      else if (!found) problems.push("The quote isn't on the page. Copy the words exactly as the page shows them.");
    }

    const shelf = shelfLifeOf(c.field);
    if (c.sourceDate && daysBetween(c.sourceDate, now) > shelf) problems.push(`Out of date: older than ${shelf} days. Find a current source.`);

    const mine = brain.filter((b) => key(b.subject, b.field) === key(c.subject, c.field));
    if (mine.some((b) => normalize(b.claim) === normalize(c.claim))) problems.push("Already in the brain: nothing to add.");
    const clashesWith =
      ONE_VALUE_FIELDS.has(c.field) || numbersOf(c.claim).length
        ? mine
            .filter((b) => normalize(b.claim) !== normalize(c.claim))
            .filter((b) => ONE_VALUE_FIELDS.has(c.field) || (numbersOf(b.claim).length > 0 && numbersOf(b.claim).join() !== numbersOf(c.claim).join() && sameThing(b.claim, c.claim)))
            .map((b) => b.claim)
        : [];

    // Other claims about the same thing with the same numbers, whose quotes were found, from other websites.
    const nums = numbersOf(c.claim).join();
    const sites = new Set<string>();
    if (found && c.sourceUrl) sites.add(siteOf(c.sourceUrl) ?? c.sourceUrl);
    if (found && nums) {
      for (const o of claims) {
        if (o.id !== c.id && quoteFound.get(o.id) && o.sourceUrl && key(o.subject, o.field) === key(c.subject, c.field) && numbersOf(o.claim).join() === nums) {
          sites.add(siteOf(o.sourceUrl) ?? o.sourceUrl);
        }
      }
    }
    const sources = sites.size;
    const passed = problems.length === 0;
    results.set(c.id, {
      passed,
      problems,
      quoteFound: found,
      sources,
      clashesWith,
      needsSecondLook: passed && (SECOND_LOOK_FIELDS.has(c.field) || clashesWith.length > 0 || sources < 2),
      checkedAt: now.toISOString(),
    });
  }
  return results;
}

/** Two numeric claims are about the same thing when they share a word besides the numbers (e.g. both "8 oz"). */
function sameThing(a: string, b: string) {
  const words = (t: string) => new Set(normalize(t).split(" ").filter((w) => w.length > 2 && !/^\d/.test(w)));
  const wa = words(a);
  return [...words(b)].some((w) => wa.has(w));
}
