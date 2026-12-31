import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { brain, BrainError, syncScope } from "@/lib/brain";
import { appTool } from "@/lib/core";

/**
 * The business's brain (vybd-brain CONTRACT.md §6): the brand's approved records plus what the team said in its team
 * chat (WhatsApp), searched together. Only what every member may see is in the brain, and team chat is shown only
 * to members of the business itself, not to people invited to this one brand.
 */
const NOT_CONNECTED = "This business's brain isn't connected yet. Use search_knowledge and the brief instead.";

export const searchBusinessMemory = appTool({
  name: "search_business_memory",
  description:
    "Search the business's memory: what the team said and decided in its team chat (WhatsApp), together with the " +
    "brand's approved brief, rules, knowledge and products. Use it for questions like 'what did we decide about X' or " +
    "'what did the team say about Y'. Returns passages with their source: a record (type, title) or the team chat " +
    "(who, when). Answer only from what it returns and say where each part came from. Records outrank chat; for " +
    "price, SKU or stock, use find_products.",
  input: z.object({
    query: z.string().trim().min(1).max(300),
    limit: z.number().int().min(1).max(20).optional().describe("How many passages at most. Default 8."),
  }),
  output: z.object({
    connected: z.boolean(),
    hits: z.array(
      z.object({
        text: z.string(),
        kind: z.string(),
        source: z.union([
          z.object({ kind: z.literal("record"), type: z.string(), id: z.string(), version: z.number(), title: z.string().optional() }),
          z.object({ kind: z.literal("team_chat"), author: z.string().optional(), at: z.string() }),
        ]),
      }),
    ),
    guidance: z.string(),
  }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "brand",
  handler: async ({ query, limit }, { ctx, db: tx }) => {
    const client = brain();
    const off = { connected: false, hits: [], guidance: NOT_CONNECTED };
    if (!client) return off;
    const [row] = await tx.execute<{ business_id: string; in_business: boolean }>(
      sql`select b.business_id, b.business_id in (select app_business_ids()) as in_business from brands b where b.id = ${ctx.brandId}::uuid`,
    );
    const scope = syncScope();
    if (!row || !scope || (scope !== "all" && !scope.includes(row.business_id))) return off;
    try {
      const { results } = await client.search({
        business: row.business_id,
        brand: ctx.brandId,
        sources: row.in_business ? ["records", "team_chat"] : ["records"],
        query,
        k: limit ?? 8,
      });
      return {
        connected: true,
        hits: results.map((r) => ({ text: r.text, kind: r.kind, source: r.source })),
        guidance: results.length
          ? "Answer only from these passages and name each source (record title, or who said it in the team chat and when)."
          : "The business's memory doesn't cover this. Say so, or try search_knowledge.",
      };
    } catch (err) {
      if (err instanceof BrainError && err.status === 404) return off;
      throw err;
    }
  },
});

export const BRAIN_TOOLS = [searchBusinessMemory];
