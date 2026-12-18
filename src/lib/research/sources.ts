import { numbersOf, quoteOnPage } from "./checks";
import { fetchPage, type PageResult } from "./fetch-page";

/** Loads every distinct link once, at most 8 at a time. */
export async function loadPages(urls: string[]) {
  const unique = [...new Set(urls)];
  const pages = new Map<string, PageResult>();
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(8, unique.length) }, async () => {
      while (next < unique.length) {
        const url = unique[next++];
        pages.set(url, await fetchPage(url));
      }
    }),
  );
  return pages;
}

/**
 * Why a quoted source doesn't hold up, or null when it does: the quote must be on its page, word for word, and every
 * number in the claim must be in the quote. Used wherever Claude cites the web (personas, market snapshots).
 */
export function sourceProblem(s: { url: string; quote: string; claim?: string }, pages: Map<string, PageResult>): string | null {
  const page = pages.get(s.url);
  if (!page) return "the page wasn't loaded";
  if (!page.ok) return page.blocked ? `${page.reason}; the quote may be right, so cite another page that says it` : page.reason;
  if (!quoteOnPage(page.text, s.quote)) return "the quote isn't on the page";
  if (s.claim) {
    const inQuote = new Set(numbersOf(s.quote));
    const missing = numbersOf(s.claim).filter((n) => !inQuote.has(n));
    if (missing.length) return `${missing.join(", ")} in the claim ${missing.length === 1 ? "isn't" : "aren't"} in the quote`;
  }
  return null;
}
