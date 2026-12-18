import "server-only";
import { z } from "zod";
import type { Ctx } from "@/lib/contracts";
import { appTool, ForbiddenError, InvalidStateError, withBrand } from "@/lib/core";
import { getBrief } from "@/lib/knowledge";
import {
  addFact,
  brainFactsFor,
  checkClaims,
  COMPETITOR_FIELDS,
  DECLINED_CLAIM_DAYS,
  deleteClaims,
  fetchPage,
  getClaims,
  listClaims,
  listCompetitors,
  METHODS,
  proposalsOf,
  RESEARCH_KINDS,
  researchGate,
  saveClaims,
  setReviewers,
  secondLookFor,
  shelfLifeOf,
  stateOf,
  storeChecks,
  UNSENT_CLAIM_DAYS,
  type CheckResult,
  type PageResult,
} from "@/lib/research";

/**
 * M4 research tools, shared by every kind of research (competitors first). The person's own Claude does the searching;
 * these save its claims privately, check them on our server (quote on the page, shelf life, sources, duplicates) and
 * take the ones that pass to the owner, claim by claim. Built to the token rules in the status doc: short
 * descriptions, flat inputs, small compact replies; the method arrives only with start_research.
 */

const kind = z.enum(RESEARCH_KINDS);
const ids = z.array(z.uuid()).min(1).max(50);
const scopeOf = (ctx: Ctx) => ({ brandId: ctx.brandId, userId: ctx.principalId });
/** A passed check older than this must be run again before proposing. */
const CHECK_VALID_DAYS = 7;

export const startResearch = appTool({
  name: "start_research",
  description: "Start research for the brand. Returns the method to follow, the brief fields it needs and what the brain already knows.",
  input: z.object({ kind }),
  output: z.object({
    method: z.string(),
    brief: z.record(z.string(), z.unknown()),
    known: z.array(z.object({ name: z.string(), facts: z.number(), fields: z.array(z.string()), outOfDate: z.number() })),
  }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "brand",
  compact: true,
  handler: async ({ kind }, { ctx, db: tx }) => {
    const fields = ((await getBrief(tx, ctx.brandId))?.fields ?? {}) as Record<string, unknown>;
    const brief = Object.fromEntries(["oneLiner", "customer", "positioning", "price", "channels", "competitors"].filter((k) => fields[k] != null).map((k) => [k, fields[k]]));
    const known = (await listCompetitors(tx, ctx.brandId, shelfLifeOf)).map((c) => ({
      name: c.name,
      facts: c.facts.length,
      fields: [...new Set(c.facts.map((f) => f.field))],
      outOfDate: c.facts.filter((f) => f.outOfDate).length,
    }));
    return { method: METHODS[kind], brief, known };
  },
});

export const saveResearch = appTool({
  name: "save_research",
  description: "Save research claims to the person's private research, one fact each with its source link and exact quote. Saves at once; nothing reaches the brand.",
  input: z.object({
    kind,
    claims: z
      .array(
        z.object({
          subject: z.string().trim().min(1).max(200).describe("e.g. the competitor's name"),
          field: z.enum(COMPETITOR_FIELDS),
          claim: z.string().trim().min(1).max(500),
          sourceUrl: z.url().max(2000).optional(),
          quote: z.string().trim().max(500).optional().describe("Exact words on the page"),
          sourceDate: z.iso.date().optional(),
          question: z.string().trim().max(300).optional().describe("The brand question it answers"),
        }),
      )
      .min(1)
      .max(50),
  }),
  output: z.object({ claimIds: z.array(z.string()), skipped: z.number().describe("Already saved before") }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async ({ kind, claims }, { ctx, db: tx }) => saveClaims(tx, ctx, kind, claims),
});

export const listResearch = appTool({
  name: "list_research",
  description: "List the person's saved claims and where each stands (from: mine), or what the brain holds (from: brain).",
  input: z.object({
    kind: kind.optional(),
    from: z.enum(["mine", "brain"]).optional().describe("Default mine"),
    subject: z.string().trim().max(200).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    offset: z.number().int().min(0).optional(),
  }),
  output: z.object({
    total: z.number(),
    note: z.string().optional(),
    claims: z
      .array(z.object({ id: z.string(), subject: z.string(), field: z.string(), claim: z.string(), state: z.string(), problems: z.array(z.string()).optional() }))
      .optional(),
    competitors: z
      .array(
        z.object({
          name: z.string(),
          facts: z.array(z.object({ field: z.string(), claim: z.string(), url: z.string(), checked: z.string(), outOfDate: z.boolean().optional() })),
        }),
      )
      .optional(),
  }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async ({ kind, from, subject, limit, offset }, { ctx, db: tx }) => {
    if (from === "brain") {
      const all = await listCompetitors(tx, ctx.brandId, shelfLifeOf, { name: subject });
      const page = all.slice(offset ?? 0, (offset ?? 0) + (limit ?? 20));
      return {
        total: all.length,
        competitors: page.map((c) => ({
          name: c.name,
          facts: c.facts.map((f) => ({
            field: f.field,
            claim: f.claim,
            url: f.sourceUrl,
            checked: f.checkedAt.toISOString().slice(0, 10),
            ...(f.outOfDate ? { outOfDate: true } : {}),
          })),
        })),
      };
    }
    const { total, claims } = await listClaims(tx, ctx, { kind, subject, limit, offset });
    return {
      total,
      ...(total ? { note: `Claims not sent to the owner are deleted ${UNSENT_CLAIM_DAYS} days after saving; ones the owner didn't accept, ${DECLINED_CLAIM_DAYS} days after.` } : {}),
      claims: claims.map((c) => ({
        id: c.id,
        subject: c.subject,
        field: c.field,
        claim: c.claim,
        state: c.state,
        ...(c.state === "needs_fixing" ? { problems: (c.check as unknown as CheckResult).problems } : {}),
      })),
    };
  },
});

/** Loads every distinct link once, at most 8 at a time. */
async function loadPages(urls: string[]) {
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

type Checked = { claimIds: string[]; results: [string, CheckResult][] };

export const checkResearch = appTool({
  name: "check_research",
  description: "Check saved claims on our server: each quote must be on its page, current, and new to the brain. Returns what passed and what to fix.",
  input: z.object({ claimIds: ids }),
  output: z.object({
    passed: z.number(),
    results: z.array(z.object({ id: z.string(), passed: z.boolean(), problems: z.array(z.string()).optional(), secondLook: z.boolean().optional() })),
  }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  // Pages load here, before the call's transaction opens.
  prepare: async ({ claimIds }, ctx): Promise<Checked> => {
    const { claims, brain } = await withBrand(scopeOf(ctx), async (tx) => {
      const claims = await getClaims(tx, ctx, claimIds);
      return { claims, brain: await brainFactsFor(tx, ctx.brandId, claims.map((c) => c.subject)) };
    });
    const pages = await loadPages(claims.flatMap((c) => (c.sourceUrl && c.quote ? [c.sourceUrl] : [])));
    return { claimIds, results: [...checkClaims(claims, pages, brain)] };
  },
  handler: async (input, { ctx, db: tx }) => {
    const { results } = input as unknown as Checked;
    await storeChecks(tx, ctx, new Map(results));
    return {
      passed: results.filter(([, r]) => r.passed).length,
      results: results.map(([id, r]) => ({ id, passed: r.passed, ...(r.passed ? {} : { problems: r.problems }), ...(r.needsSecondLook ? { secondLook: true } : {}) })),
    };
  },
});

/** A claim as it goes to the owner: what it says, where it's from, and what the checks found. */
type Proposed = {
  id: string;
  subject: string;
  field: string;
  claim: string;
  sourceUrl: string;
  quote: string;
  sourceDate: string | null;
  question: string | null;
  checkedAt: string;
  sources: number;
  needsSecondLook: boolean;
  clashesWith: string[];
};

export const proposeToBrain = appTool({
  name: "propose_to_brain",
  description: "Send claims that passed check_research to the owner, who approves them one by one into the brand's records. Waits for approval.",
  input: z.object({ claimIds: ids, reason: z.string().trim().max(500).optional() }),
  output: z.object({ added: z.number(), subjects: z.array(z.string()) }),
  actionClass: "write_knowledge",
  scope: "brand:write",
  estCredits: 0,
  visibility: "brand",
  batch: { key: "claims" },
  compact: true,
  // The claims are private to the person, so their content is copied into the request here, for the owner's card.
  prepare: async ({ claimIds, reason }, ctx) =>
    withBrand(scopeOf(ctx), async (tx) => {
      const claims = await getClaims(tx, ctx, claimIds);
      const proposals = await proposalsOf(tx, ctx);
      const stale = Date.now() - CHECK_VALID_DAYS * 86_400_000;
      const notReady: string[] = [];
      for (const c of claims) {
        const state = stateOf(c, proposals.get(c.id));
        const check = c.check as unknown as CheckResult | null;
        if (state === "waiting_for_owner") notReady.push(`${c.id}: already waiting for the owner`);
        else if (!check) notReady.push(`${c.id}: not checked yet (run check_research)`);
        else if (!check.passed) notReady.push(`${c.id}: didn't pass its check`);
        else if (!c.checkedAt || c.checkedAt.getTime() < stale) notReady.push(`${c.id}: checked over ${CHECK_VALID_DAYS} days ago (run check_research again)`);
      }
      if (notReady.length) throw new InvalidStateError(`Nothing was sent. Leave out or fix: ${notReady.join("; ")}`);
      const proposed = claims.map((c): Proposed => {
          const check = c.check as unknown as CheckResult;
          return {
            id: c.id,
            subject: c.subject,
            field: c.field,
            claim: c.claim,
            sourceUrl: c.sourceUrl!,
            quote: c.quote!,
            sourceDate: c.sourceDate,
            question: c.question,
            checkedAt: check.checkedAt,
            sources: check.sources,
            needsSecondLook: check.needsSecondLook,
            clashesWith: check.clashesWith,
          };
        });
      // Flagged claims get a teammate's look before the owner can approve (approvalGate below).
      const secondLook = await secondLookFor(tx, ctx.brandId, ctx.principalId, proposed);
      return { claimIds, ...(reason ? { reason } : {}), secondLook, claims: proposed };
    }),
  approvalGate: (tx, action) => researchGate(tx, action),
  // Runs once the owner approves, as the person who proposed, with just the claims the owner kept. Their private
  // copies are deleted then: the brain's copy is the one kept.
  handler: async (input, { ctx, db: tx }) => {
    const { claims } = input as unknown as { claims: Proposed[] };
    await getClaims(tx, ctx, claims.map((c) => c.id));
    for (const c of claims) await addFact(tx, ctx, c);
    await deleteClaims(tx, ctx, claims.map((c) => c.id));
    return { added: claims.length, subjects: [...new Set(claims.map((c) => c.subject))] };
  },
});

/**
 * The owner names who gives research its second look, from the Approvals settings page. People-only and web-only:
 * no AI app is offered it, so nothing an AI reads can choose its own reviewer.
 */
export const setResearchReviewers = appTool({
  name: "set_research_reviewers",
  description: "Name the teammates who give research its second look. None: anyone who isn't the proposer or the owner.",
  input: z.object({ userIds: z.array(z.string().min(1).max(100)).max(50) }),
  output: z.object({ reviewers: z.number(), changed: z.boolean() }),
  actionClass: "write_knowledge",
  scope: "brand:write",
  estCredits: 0,
  visibility: "brand",
  surfaces: ["web"],
  peopleOnly: true,
  roles: ["owner"],
  handler: async ({ userIds }, { ctx, db: tx }) => {
    if (ctx.role !== "owner") throw new ForbiddenError("Only the owner names research reviewers.");
    return setReviewers(tx, ctx, userIds);
  },
});

export const RESEARCH_TOOLS = [startResearch, saveResearch, listResearch, checkResearch, proposeToBrain, setResearchReviewers];
