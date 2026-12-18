/**
 * What customer interviews say about the brief: plain counting, no model. The brief's main claims are the
 * assumptions; each interview records whether it supports or contradicts them, with the evidence. Pure.
 */

export const ASSUMPTIONS = ["customer", "problem", "alternative", "positioning", "price", "channels", "other"] as const;
export type Assumption = (typeof ASSUMPTIONS)[number];
export const VERDICTS = ["supports", "contradicts", "unclear"] as const;
export type Verdict = (typeof VERDICTS)[number];

export const ASSUMPTION_LABELS: Record<Assumption, string> = {
  customer: "Who buys it",
  problem: "The problem",
  alternative: "What they use today",
  positioning: "Why it's different",
  price: "The price",
  channels: "Where they'd buy",
  other: "Other",
};

export const INTERVIEW_KEEP_DAYS = 60;
/** Fewer interviews than this and no assumption is called either way. */
export const ENOUGH_INTERVIEWS = 5;

export interface Finding {
  about: Assumption;
  verdict: Verdict;
  evidence: string;
}

/** The brief's claims, as statements to test. Lists become one line; missing fields are left out. */
export function assumptionsOf(brief: Record<string, unknown>) {
  return ASSUMPTIONS.filter((k) => k !== "other").flatMap((key) => {
    const v = brief[key];
    const statement = Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v.trim() : "";
    return statement ? [{ key, label: ASSUMPTION_LABELS[key], statement }] : [];
  });
}

export type Standing = "holding up" | "in doubt" | "mixed" | "untested";

/**
 * Per assumption: how many interviews support or contradict it, and where it stands. "Holding up" needs at least
 * 3 interviews in support and none against; "in doubt" at least 2 against and more against than for.
 */
export function tally(interviews: { who: string; findings: Finding[] }[], brief: Record<string, unknown>) {
  const statements = new Map(assumptionsOf(brief).map((a) => [a.key as Assumption, a.statement]));
  const keys = ASSUMPTIONS.filter((k) => statements.has(k) || interviews.some((i) => i.findings.some((f) => f.about === k)));
  const rows = keys.map((key) => {
    const found = interviews.flatMap((i) => i.findings.filter((f) => f.about === key).map((f) => ({ ...f, who: i.who })));
    const n = (v: Verdict) => found.filter((f) => f.verdict === v).length;
    const supports = n("supports");
    const contradicts = n("contradicts");
    const unclear = n("unclear");
    const standing: Standing =
      found.length === 0 ? "untested" : contradicts >= 2 && contradicts > supports ? "in doubt" : supports >= 3 && contradicts === 0 ? "holding up" : "mixed";
    return {
      key,
      label: ASSUMPTION_LABELS[key],
      statement: statements.get(key) ?? null,
      supports,
      contradicts,
      unclear,
      standing,
      // Contradictions first: they're what should change the brief.
      evidence: [...found.filter((f) => f.verdict === "contradicts"), ...found.filter((f) => f.verdict !== "contradicts")]
        .slice(0, 4)
        .map((f) => ({ verdict: f.verdict, text: f.evidence, who: f.who })),
    };
  });
  return {
    interviews: interviews.length,
    note: interviews.length < ENOUGH_INTERVIEWS ? `Only ${interviews.length} interview${interviews.length === 1 ? "" : "s"} so far: talk to at least ${ENOUGH_INTERVIEWS} before changing the brief.` : null,
    assumptions: rows,
  };
}

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const PHONE = /\+?\d[\d\s().-]{7,}\d/g;

/** Interviews keep what people said, not how to reach them: emails and phone numbers are refused. */
export function contactDetailsIn(text: string) {
  const found: string[] = [];
  if (EMAIL.test(text)) found.push("an email address");
  if ((text.match(PHONE) ?? []).some((m) => m.replace(/\D/g, "").length >= 9)) found.push("a phone number");
  return found;
}
