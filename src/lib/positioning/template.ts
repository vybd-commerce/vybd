/**
 * Positioning options as one knowledge item: three alternatives with their trade-offs, a recommendation, the proof
 * needed, and the competitors behind them with their sources. Pure.
 */

export const OPTIONS_TITLE = "Positioning options";
/** An option is only as good as the map behind it, so a set needs at least this many competitors. */
export const MIN_COMPETITORS = 3;
/** Competitors move: a set of options asks to be checked again after this long. */
const OPTIONS_CHECK_MONTHS = 6;

export interface Positioning {
  competitors: { name: string; position: string; gap: string; quote: string; url: string }[];
  options: { name: string; statement: string; gains: string; givesUp: string }[];
  /** The recommended option, counted from 1. */
  pick: number;
  why: string;
  proof: { claim: string; how: string }[];
}

export function composeOptions(p: Positioning, today: Date) {
  const day = today.toISOString().slice(0, 10);
  const checkBy = new Date(today);
  checkBy.setUTCMonth(checkBy.getUTCMonth() + OPTIONS_CHECK_MONTHS);
  const sources = [...new Set(p.competitors.map((c) => c.url))];
  const lines = ["Options to choose from, not a decision. The brand's positioning is whatever its brief says.", ""];
  for (const [n, o] of p.options.entries()) {
    lines.push(`OPTION ${n + 1}: ${o.name}`, o.statement, `- Gains: ${o.gains}`, `- Gives up: ${o.givesUp}`, "");
  }
  lines.push("RECOMMENDATION", `Option ${p.pick}, ${p.options[p.pick - 1].name}: ${p.why}`, "");
  lines.push("PROOF NEEDED", ...p.proof.map((x) => `- ${x.claim} How: ${x.how}`), "");
  lines.push("COMPETITORS");
  for (const c of p.competitors) {
    lines.push(`- ${c.name}: ${c.position} [${sources.indexOf(c.url) + 1}]`, `  "${c.quote}"`, `  Gap (a judgement): ${c.gap}`);
  }
  lines.push("", "SOURCES", ...sources.map((url, n) => `[${n + 1}] ${url}`));
  lines.push("", `Every quote was found on its page on ${day}.`);
  return {
    title: `${OPTIONS_TITLE}, ${day}`,
    text: lines.join("\n"),
    origin: `Positioning work, ${p.competitors.length} competitors, checked ${day}`,
    checkBy: checkBy.toISOString().slice(0, 10),
  };
}
