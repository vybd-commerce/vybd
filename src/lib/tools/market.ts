import "server-only";
import { z } from "zod";
import { appTool, InvalidStateError } from "@/lib/core";
import { briefFields } from "@/lib/interviews";
import { createItem } from "@/lib/knowledge";
import { composeSnapshot, existingSnapshots, MARKET_METHOD, SECTION_TITLES, SECTIONS } from "@/lib/market";
import { loadPages, sourceProblem } from "@/lib/research";

/**
 * M4 market snapshot. start_market_snapshot gives Claude the method, the template and what the brand already has;
 * save_snapshot loads every source page and checks every quote before the call is recorded, then sends the composed
 * snapshot to the owner as one knowledge item. Nothing reaches the brand's knowledge without the owner's approval.
 */

const BRIEF_KEYS = ["oneLiner", "customer", "price", "channels", "competitors"] as const;

export const startMarketSnapshot = appTool({
  name: "start_market_snapshot",
  description: "Start a market snapshot: the method, the template's sections, the brief, and the brand's earlier snapshots.",
  input: z.object({}),
  output: z.object({
    method: z.string(),
    sections: z.record(z.string(), z.string()),
    brief: z.record(z.string(), z.unknown()),
    existing: z.array(z.object({ itemId: z.string(), title: z.string(), updated: z.string(), checkBy: z.string().nullable() })),
  }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async (_input, { ctx, db: tx }) => {
    const brief = await briefFields(tx, ctx.brandId);
    return {
      method: MARKET_METHOD,
      sections: SECTION_TITLES,
      brief: Object.fromEntries(BRIEF_KEYS.filter((k) => brief[k] != null).map((k) => [k, brief[k]])),
      existing: await existingSnapshots(tx, ctx),
    };
  },
});

type Prepared = { item: { title: string; text: string; origin: string; checkBy: string; replaces?: string } };

export const saveSnapshot = appTool({
  name: "save_snapshot",
  description: "Check every source, then send the market snapshot to the owner as one knowledge item. Waits for approval.",
  input: z.object({
    market: z.string().trim().min(1).max(120).describe('e.g. "US soy candles"'),
    summary: z.string().trim().min(1).max(1000).describe("The takeaway for the brand, in 2 to 4 sentences"),
    findings: z
      .array(
        z.object({
          section: z.enum(SECTIONS),
          claim: z.string().trim().min(1).max(300),
          quote: z.string().trim().min(1).max(500).describe("The exact sentence from the page"),
          url: z.url(),
          sourceDate: z.string().trim().max(20).optional(),
        }),
      )
      .min(1)
      .max(30),
    replaces: z.uuid().optional().describe("An earlier snapshot's itemId"),
    reason: z.string().trim().max(500).optional(),
  }),
  output: z.object({ itemId: z.string(), title: z.string() }),
  actionClass: "write_knowledge",
  scope: "brand:write",
  estCredits: 0,
  visibility: "brand",
  compact: true,
  // Loads the pages before anything is recorded: a snapshot with a failed source never reaches the owner.
  prepare: async (input) => {
    if (new Set(input.findings.map((f) => f.url)).size > 12) throw new InvalidStateError("Use at most 12 different pages in one snapshot");
    const pages = await loadPages(input.findings.map((f) => f.url));
    const problems = input.findings.flatMap((f, n) => {
      const why = sourceProblem(f, pages);
      return why ? [`finding ${n + 1} (${f.claim.slice(0, 60)}): ${why}`] : [];
    });
    if (problems.length) throw new InvalidStateError(`Nothing was sent. Fix or leave out: ${problems.join("; ")}`);
    const item: Prepared["item"] = { ...composeSnapshot(input, new Date()), ...(input.replaces ? { replaces: input.replaces } : {}) };
    return { ...input, item };
  },
  handler: async (input, { ctx, db: tx, actionId }) => {
    const { item } = input as typeof input & Prepared;
    if (!item) throw new InvalidStateError("This snapshot wasn't checked");
    const added = await createItem(tx, ctx, { ...item, kind: "document", visibility: "brand" }, actionId);
    return { itemId: added.itemId, title: added.title };
  },
});

export const MARKET_TOOLS = [startMarketSnapshot, saveSnapshot];
