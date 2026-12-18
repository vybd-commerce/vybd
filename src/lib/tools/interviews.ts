import "server-only";
import { z } from "zod";
import { appTool } from "@/lib/core";
import {
  ASSUMPTIONS,
  assumptionsOf,
  briefFields,
  deleteInterview,
  insights,
  INTERVIEW_METHOD,
  listInterviews,
  saveInterview,
  shareInterview,
  VERDICTS,
} from "@/lib/interviews";

/**
 * M4 customer interviews. interview_guide gives Claude the method and the brief's assumptions to test; log_interview
 * keeps an interview privately (no contact details); list_insights adds up what the interviews the person can see say
 * about each assumption, worked out on our server. Changing the brief stays a proposal to the owner. Share and delete
 * are web-only.
 */

const standingOut = z.object({
  about: z.string(),
  statement: z.string().nullable(),
  supports: z.number(),
  contradicts: z.number(),
  unclear: z.number(),
  standing: z.string(),
  evidence: z.array(z.object({ verdict: z.string(), text: z.string(), who: z.string() })),
});

export const interviewGuide = appTool({
  name: "interview_guide",
  description: "Start customer interviews: the method, the brief's assumptions to test and its open questions.",
  input: z.object({}),
  output: z.object({
    method: z.string(),
    assumptions: z.array(z.object({ key: z.string(), statement: z.string() })),
    openQuestions: z.array(z.string()),
    interviewsSoFar: z.number(),
  }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async (_input, { ctx, db: tx }) => {
    const brief = await briefFields(tx, ctx.brandId);
    const { total } = await listInterviews(tx, ctx, { limit: 1 });
    return {
      method: INTERVIEW_METHOD,
      assumptions: assumptionsOf(brief).map((a) => ({ key: a.key, statement: a.statement })),
      openQuestions: Array.isArray(brief.openQuestions) ? (brief.openQuestions as string[]) : [],
      interviewsSoFar: total,
    };
  },
});

export const logInterview = appTool({
  name: "log_interview",
  description: "Save a customer interview to the person's private interviews (interviewId: revise one). No names or contact details.",
  input: z.object({
    interviewId: z.uuid().optional(),
    who: z.string().trim().min(1).max(200).describe('e.g. "candle buyer, 30s, rents"'),
    heldOn: z.iso.date().optional(),
    notes: z.string().trim().max(5000).optional(),
    quotes: z.array(z.string().trim().min(1).max(500)).max(20).optional().describe("Their exact words"),
    findings: z
      .array(z.object({ about: z.enum(ASSUMPTIONS), verdict: z.enum(VERDICTS), evidence: z.string().trim().min(1).max(500) }))
      .max(20)
      .optional(),
  }),
  output: z.object({ interviewId: z.string() }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async (input, { ctx, db: tx }) => saveInterview(tx, ctx, input),
});

export const listInsights = appTool({
  name: "list_insights",
  description: "What the person's interviews and the team's shared ones say about each brief assumption: counts, standing, evidence.",
  input: z.object({ mineOnly: z.boolean().optional() }),
  output: z.object({ interviews: z.number(), note: z.string().nullable(), assumptions: z.array(standingOut) }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async ({ mineOnly }, { ctx, db: tx }) => {
    const r = await insights(tx, ctx, { mineOnly });
    return {
      ...r,
      assumptions: r.assumptions.map((a) => ({
        about: a.key,
        statement: a.statement,
        supports: a.supports,
        contradicts: a.contradicts,
        unclear: a.unclear,
        standing: a.standing,
        evidence: a.evidence,
      })),
    };
  },
});

/** Web only, by the author: AI apps never share a person's interviews. */
export const shareInterviewTool = appTool({
  name: "share_interview",
  description: "Share one of your interviews with the team, or make it private again.",
  input: z.object({ interviewId: z.uuid(), shared: z.boolean() }),
  output: z.object({ shared: z.boolean(), changed: z.boolean() }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  surfaces: ["web"],
  peopleOnly: true,
  handler: async ({ interviewId, shared }, { ctx, db: tx }) => shareInterview(tx, ctx, interviewId, shared),
});

export const deleteInterviewTool = appTool({
  name: "delete_interview",
  description: "Delete one of your interviews.",
  input: z.object({ interviewId: z.uuid() }),
  output: z.object({ deleted: z.boolean() }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  surfaces: ["web"],
  peopleOnly: true,
  handler: async ({ interviewId }, { ctx, db: tx }) => deleteInterview(tx, ctx, interviewId),
});

export const INTERVIEW_TOOLS = [interviewGuide, logInterview, listInsights, shareInterviewTool, deleteInterviewTool];
