import "server-only";
import { IDEA_KEEP_DAYS, type IdeaKind } from "./checks";

/** What start_brainstorm hands the person's Claude: costs tokens only in conversations that brainstorm. */
const FOR_KIND: Record<IdeaKind, string> = {
  name: "Names: short, easy to say and spell, nothing a competitor in 'rivals' uses. Mix styles (descriptive, invented, evocative).",
  product: "Products: what it is, the size or variant, and the price it would sell at (price, a number). Fit the brand's materials and customer.",
  angle: "Angles: one sentence each on why this customer buys, a different reason or moment per angle, not slogans.",
  tagline: "Taglines: under 8 words, in the brand's voice, saying what makes it different.",
  other: "Ideas: one clear sentence each.",
};

export function methodFor(kind: IdeaKind) {
  return [
    "Use the brief, voice and values below. Never suggest anything that breaks a rule in 'rules'.",
    FOR_KIND[kind],
    "Go wide first: 10 to 20 ideas that differ from each other and from 'taken'. Then score each 1 to 5 on fit (this customer " +
      "and positioning), fresh (unlike the rivals) and clear (understood at once), honestly: most ideas score 2 or 3.",
    "Show the person the best few with a line on why, then ask which to save. save_ideas only what they want kept (with the scores). " +
      "Our server drops ideas that break a hard rule and skips repeats; it tells you which.",
    "Pass back the brainstormId save_ideas returns to add another round to the same brainstorm. shortlist_idea marks the ones " +
      "they like most. Brainstorms are private; the person can share one with the team on the Ideas page.",
    `Ideas not shortlisted are deleted after ${IDEA_KEEP_DAYS} days unless shared. At the end, offer to remember one short milestone note (the favourites and why).`,
  ].join("\n");
}
