import "server-only";
import { z } from "zod";
import { appTool } from "@/lib/core";
import { brainstormContext, deleteBrainstorm, ideaRules, IDEA_KINDS, methodFor, saveIdeas, shareBrainstorm, shortlistIdeas } from "@/lib/brainstorm";
import { getBrief } from "@/lib/knowledge";
import { listBeliefs } from "@/lib/policy";

/**
 * M4 brainstorm tools. The person's own Claude has the ideas; start_brainstorm gives it the brand and a method,
 * save_ideas keeps a round privately (our server drops what breaks a hard rule and skips repeats), shortlist_idea
 * marks favourites. Sharing with the team and deleting are on the web only, by the author. Token rules as research.
 */

const kind = z.enum(IDEA_KINDS);
const score = z.number().int().min(1).max(5);

export const startBrainstorm = appTool({
  name: "start_brainstorm",
  description: "Start brainstorming for the brand: names, products, angles or taglines. Returns the method, the brand's brief, voice and rules, and ideas already had.",
  input: z.object({ kind }),
  output: z.object({
    method: z.string(),
    brief: z.record(z.string(), z.unknown()),
    voice: z.array(z.string()),
    rules: z.array(z.string()),
    rivals: z.array(z.string()),
    taken: z.array(z.string()),
    shortlist: z.array(z.object({ id: z.string(), text: z.string() })),
  }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async ({ kind }, { ctx, db: tx }) => {
    const fields = ((await getBrief(tx, ctx.brandId))?.fields ?? {}) as Record<string, unknown>;
    const brief = Object.fromEntries(["name", "oneLiner", "customer", "positioning", "price", "channels"].filter((k) => fields[k] != null).map((k) => [k, fields[k]]));
    const beliefs = await listBeliefs(tx, ctx.brandId);
    const { competitorNames } = await ideaRules(tx, ctx.brandId);
    return {
      method: methodFor(kind),
      brief,
      voice: beliefs.filter((b) => b.kind !== "rule").map((b) => b.text),
      rules: beliefs.filter((b) => b.kind === "rule").map((b) => b.text),
      rivals: competitorNames,
      ...(await brainstormContext(tx, ctx, kind)),
    };
  },
});

export const saveIdeasTool = appTool({
  name: "save_ideas",
  description: "Save ideas to the person's private brainstorm, with your 1-5 scores. Omit brainstormId to start a new one. Drops ideas that break a hard rule.",
  input: z.object({
    brainstormId: z.uuid().optional(),
    kind,
    topic: z.string().trim().min(1).max(200).describe("What the brainstorm is for"),
    ideas: z
      .array(
        z.object({
          text: z.string().trim().min(1).max(300),
          why: z.string().trim().max(300).optional(),
          price: z.number().positive().max(100_000).optional().describe("Product ideas"),
          fit: score.optional(),
          fresh: score.optional(),
          clear: score.optional(),
        }),
      )
      .min(1)
      .max(30),
  }),
  output: z.object({
    brainstormId: z.string(),
    saved: z.array(z.object({ id: z.string(), text: z.string(), flags: z.array(z.string()) })),
    dropped: z.array(z.object({ text: z.string(), reason: z.string() })),
    repeats: z.number(),
  }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async (input, { ctx, db: tx }) => saveIdeas(tx, ctx, input),
});

export const shortlistIdea = appTool({
  name: "shortlist_idea",
  description: "Mark the person's favourite ideas (on: false to unmark).",
  input: z.object({ ideaIds: z.array(z.uuid()).min(1).max(50), on: z.boolean().optional() }),
  output: z.object({ changed: z.number() }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async ({ ideaIds, on }, { ctx, db: tx }) => shortlistIdeas(tx, ctx, ideaIds, on ?? true),
});

/** Web only, by the author: AI apps never share a person's ideas with the team. */
export const shareBrainstormTool = appTool({
  name: "share_brainstorm",
  description: "Share one of your brainstorms with the team, or make it private again.",
  input: z.object({ brainstormId: z.uuid(), shared: z.boolean() }),
  output: z.object({ shared: z.boolean(), changed: z.boolean() }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  surfaces: ["web"],
  peopleOnly: true,
  handler: async ({ brainstormId, shared }, { ctx, db: tx }) => shareBrainstorm(tx, ctx, brainstormId, shared),
});

export const deleteBrainstormTool = appTool({
  name: "delete_brainstorm",
  description: "Delete one of your brainstorms and its ideas.",
  input: z.object({ brainstormId: z.uuid() }),
  output: z.object({ deleted: z.boolean() }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  surfaces: ["web"],
  peopleOnly: true,
  handler: async ({ brainstormId }, { ctx, db: tx }) => deleteBrainstorm(tx, ctx, brainstormId),
});

export const BRAINSTORM_TOOLS = [startBrainstorm, saveIdeasTool, shortlistIdea, shareBrainstormTool, deleteBrainstormTool];
