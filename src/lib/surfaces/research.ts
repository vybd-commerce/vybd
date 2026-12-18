import "server-only";
import { inArray } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import type { ApprovalItem, Ctx } from "@/lib/contracts";
import { withBrand } from "@/lib/core";
import { flaggedOf, listCompetitors, lookersFor, reviewersOf, reviewsOf, shelfLifeOf, waitingForMyLook, type SecondLook } from "@/lib/research";

/** The Competitors page's data and the approval card for research claims sent to the owner (propose_to_brain). */

const scope = (ctx: Ctx) => ({ brandId: ctx.brandId, userId: ctx.principalId });

export const FIELD_NAMES: Record<string, string> = {
  website: "Website",
  price: "Price",
  product: "Product",
  positioning: "Positioning",
  channel: "Where it sells",
  reviews: "What reviewers say",
  other: "Other",
};

async function names(tx: Tx, ids: (string | null)[]) {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  if (!unique.length) return new Map<string, string>();
  const rows = await tx.select({ id: schema.users.id, name: schema.users.name, email: schema.users.email }).from(schema.users).where(inArray(schema.users.id, unique));
  return new Map(rows.map((r) => [r.id, r.name || r.email || "A teammate"]));
}

/** The Competitors page: the brand's competitors, and research requests waiting for this person's second look. */
export async function competitorsView(ctx: Ctx) {
  return withBrand(scope(ctx), async (tx) => {
    const waiting = await waitingForMyLook(tx, ctx);
    const who = await names(tx, waiting.map((w) => w.principalId));
    return {
      competitors: await listCompetitors(tx, ctx.brandId, shelfLifeOf),
      toReview: waiting.map((w) => ({
        actionId: w.id,
        requestedByName: who.get(w.principalId) ?? "A teammate",
        createdAt: w.createdAt,
        reason: typeof w.input.reason === "string" ? w.input.reason : null,
        // Only the flagged claims, each with its position in the request.
        claims: cardClaims(w.input)
          .map((c, n) => ({ ...c, n }))
          .filter((c) => flaggedOf(w.input).includes(c.n)),
      })),
    };
  });
}

type CardClaim = {
  subject: string;
  field: string;
  claim: string;
  sourceUrl: string;
  site: string;
  quote: string;
  sourceDate: string | null;
  question: string | null;
  sources: number;
  needsSecondLook: boolean;
  clashesWith: string[];
};

export interface ResearchCard {
  claims: (CardClaim & { struck: boolean })[];
  /** needed: a teammate looks first; no_teammate: nobody but the proposer and owner could; none: nothing flagged. */
  secondLook: SecondLook;
  /** Once a teammate looked: who, and how many they struck. */
  review: { by: string; struck: number } | null;
  /** While only the owner's named reviewers can look: who, and when it opens to everyone. */
  waitingFor: { names: string[]; openAt: Date } | null;
}

function cardClaims(input: Record<string, unknown>): CardClaim[] {
  const claims = Array.isArray(input.claims) ? (input.claims as Record<string, unknown>[]) : [];
  return claims.map((c) => {
    const url = String(c.sourceUrl ?? "");
    let site = url;
    try {
      site = new URL(url).hostname.replace(/^www\./, "");
    } catch {}
    return {
      subject: String(c.subject ?? ""),
      field: FIELD_NAMES[String(c.field)] ?? String(c.field ?? ""),
      claim: String(c.claim ?? ""),
      sourceUrl: url,
      site,
      quote: String(c.quote ?? ""),
      sourceDate: typeof c.sourceDate === "string" ? c.sourceDate : null,
      question: typeof c.question === "string" ? c.question : null,
      sources: Number(c.sources ?? 1),
      needsSecondLook: c.needsSecondLook === true,
      clashesWith: Array.isArray(c.clashesWith) ? c.clashesWith.map(String) : [],
    };
  });
}

/** What a propose_to_brain request would add, claim by claim, with what the checks and the second look found. */
export async function researchCardOf(
  tx: Tx,
  ctx: Ctx,
  i: Pick<ApprovalItem, "tool" | "input" | "actionId" | "requestedBy" | "createdAt">,
): Promise<ResearchCard | null> {
  if (i.tool !== "propose_to_brain") return null;
  const secondLook = (["needed", "no_teammate", "none"] as const).find((v) => v === i.input.secondLook) ?? "none";
  const review = secondLook === "needed" ? (await reviewsOf(tx, [i.actionId])).get(i.actionId) : undefined;
  const struck = new Set(review?.struck ?? []);
  const by = review ? ((await names(tx, [review.reviewerId])).get(review.reviewerId ?? "") ?? "A teammate") : null;
  let waitingFor: ResearchCard["waitingFor"] = null;
  if (secondLook === "needed" && !review) {
    const { named, openAt } = lookersFor({ principalId: i.requestedBy, createdAt: i.createdAt }, await reviewersOf(tx, ctx.brandId));
    if (named.length && openAt) waitingFor = { names: [...(await names(tx, named)).values()], openAt };
  }
  return {
    claims: cardClaims(i.input).map((c, n) => ({ ...c, struck: struck.has(n) })),
    secondLook,
    review: review && by ? { by, struck: struck.size } : null,
    waitingFor,
  };
}

/** A teammate's second look, from the Competitors page. Not a tool: like an approval decision, it's part of the approval flow. */
export { recordReview as giveSecondLook } from "@/lib/research";
