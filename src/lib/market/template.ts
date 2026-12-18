/**
 * The market snapshot template: one knowledge item, in sections, every finding with its source. Pure.
 */

export const SECTIONS = ["size", "growth", "groups", "channels", "prices", "risks"] as const;
export type Section = (typeof SECTIONS)[number];

export const SECTION_TITLES: Record<Section, string> = {
  size: "Market size",
  growth: "Growth and trends",
  groups: "Customer groups",
  channels: "Where people buy",
  prices: "Prices",
  risks: "Risks",
};

/** Market figures age: a snapshot asks to be checked again after this long. */
export const SNAPSHOT_CHECK_MONTHS = 6;
export const SNAPSHOT_PREFIX = "Market snapshot: ";

export interface Finding {
  section: Section;
  claim: string;
  quote: string;
  url: string;
  /** When the source was published, if known (YYYY-MM-DD or a year). */
  sourceDate?: string | null;
}

const siteOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

export function composeSnapshot(s: { market: string; summary: string; findings: Finding[] }, today: Date) {
  const day = today.toISOString().slice(0, 10);
  const checkBy = new Date(today);
  checkBy.setUTCMonth(checkBy.getUTCMonth() + SNAPSHOT_CHECK_MONTHS);
  const lines = [s.summary.trim(), ""];
  const sources: string[] = [];
  for (const section of SECTIONS) {
    const found = s.findings.filter((f) => f.section === section);
    lines.push(SECTION_TITLES[section].toUpperCase());
    if (!found.length) lines.push("- Nothing found yet.");
    for (const f of found) {
      if (!sources.includes(f.url)) sources.push(f.url);
      const n = sources.indexOf(f.url) + 1;
      lines.push(`- ${f.claim.trim()} [${n}]`, `  "${f.quote.trim()}"`);
    }
    lines.push("");
  }
  lines.push("SOURCES");
  for (const [n, url] of sources.entries()) {
    const date = s.findings.find((f) => f.url === url && f.sourceDate)?.sourceDate;
    lines.push(`[${n + 1}] ${siteOf(url)}${date ? `, ${date}` : ""}: ${url}`);
  }
  lines.push("", `Every quote was found on its page on ${day}.`);
  return {
    title: `${SNAPSHOT_PREFIX}${s.market.trim()}`,
    text: lines.join("\n"),
    origin: `Market research, ${sources.length} source${sources.length === 1 ? "" : "s"}, checked ${day}`,
    checkBy: checkBy.toISOString().slice(0, 10),
  };
}
