import "server-only";
import { z } from "zod";
import { appTool, InvalidStateError } from "@/lib/core";
import { briefFields } from "@/lib/interviews";
import { createItem } from "@/lib/knowledge";
import { listBeliefs } from "@/lib/policy";
import { composeOptions, existingOptions, knownCompetitors, MIN_COMPETITORS, POSITIONING_METHOD } from "@/lib/positioning";
import { loadPages, sourceProblem } from "@/lib/research";

/**
 * Positioning. start_positioning gives the person's own Claude the method and what the brand already knows;
 * save_positioning checks every competitor quote before the call is recorded, then sends three options to the owner
 * as one knowledge item. The brief never changes here: choosing an option is a separate update_brief.
 */

const BRIEF_KEYS = ["oneLiner", "customer", "problem", "alternative", "positioning", "price", "channels", "competitors"] as const;

export const startPositioning = appTool({
  name: "start_positioning",
  description: "Start working out the brand's positioning: the method, the brief, its rules, known competitor facts and earlier options.",
  input: z.object({}),
  output: z.object({
    method: z.string(),
    brief: z.record(z.string(), z.unknown()),
    rules: z.array(z.string()),
    competitors: z.array(
      z.object({
        name: z.string(),
        facts: z.array(z.object({ field: z.string(), claim: z.string(), quote: z.string(), url: z.string(), outOfDate: z.boolean().optional() })),
      }),
    ),
    existing: z.array(z.object({ itemId: z.string(), title: z.string(), updated: z.string(), checkBy: z.string().nullable() })),
  }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "brand",
  compact: true,
  handler: async (_input, { ctx, db: tx }) => {
    const brief = await briefFields(tx, ctx.brandId);
    return {
      method: POSITIONING_METHOD,
      brief: Object.fromEntries(BRIEF_KEYS.filter((k) => brief[k] != null).map((k) => [k, brief[k]])),
      rules: (await listBeliefs(tx, ctx.brandId)).filter((b) => b.kind === "rule").map((b) => b.text),
      competitors: await knownCompetitors(tx, ctx.brandId),
      existing: await existingOptions(tx, ctx),
    };
  },
});

/** One line of text: the item is laid out in lines, so a line break could pass for a heading or a source. */
const line = (max: number) =>
  z
    .string()
    .max(max)
    .transform((s) => s.replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1));
const allDifferent = <T>(items: T[], of: (item: T) => string) => new Set(items.map((i) => of(i).toLowerCase())).size === items.length;

type Prepared = { item: ReturnType<typeof composeOptions> & { replaces?: string } };

export const savePositioning = appTool({
  name: "save_positioning",
  description: "Check every competitor quote, then send 3 positioning options to the owner as one knowledge item. Waits for approval; the brief doesn't change.",
  input: z.object({
    competitors: z
      .array(
        z.object({
          name: line(100),
          position: line(300).describe("The position it claims today"),
          gap: line(300).describe("What that leaves open"),
          quote: line(500).describe("Exact words on the page that show the position"),
          url: z.url({ protocol: /^https?$/ }).max(2000),
        }),
      )
      .min(MIN_COMPETITORS)
      .max(8)
      .refine((c) => allDifferent(c, (x) => x.name), "List each competitor once"),
    options: z
      .array(z.object({ name: line(60), statement: line(500), gains: line(400), givesUp: line(400) }))
      .length(3)
      .refine((o) => allDifferent(o, (x) => x.name), "Each option needs a different name")
      .refine((o) => allDifferent(o, (x) => x.statement), "Each option needs a different statement"),
    pick: z.number().int().min(1).max(3).describe("The option you recommend"),
    why: line(500),
    proof: z.array(z.object({ claim: line(300), how: line(300) })).min(2).max(6),
    replaces: z.uuid().optional().describe("Earlier options' itemId"),
    reason: z.string().trim().max(500).optional(),
  }),
  output: z.object({ itemId: z.string(), title: z.string() }),
  actionClass: "write_knowledge",
  scope: "brand:write",
  estCredits: 0,
  visibility: "brand",
  compact: true,
  // Loads the pages before anything is recorded: options resting on a failed source never reach the owner.
  prepare: async (input) => {
    const pages = await loadPages(input.competitors.map((c) => c.url));
    const problems = input.competitors.flatMap((c) => {
      const why = sourceProblem({ url: c.url, quote: c.quote, claim: c.position }, pages);
      return why ? [`${c.name}: ${why}`] : [];
    });
    if (problems.length) throw new InvalidStateError(`Nothing was sent. Fix or replace: ${problems.join("; ")}`);
    const item: Prepared["item"] = { ...composeOptions(input, new Date()), ...(input.replaces ? { replaces: input.replaces } : {}) };
    return { ...input, item };
  },
  handler: async (input, { ctx, db: tx, actionId }) => {
    const { item } = input as typeof input & Prepared;
    if (!item) throw new InvalidStateError("These options weren't checked");
    const added = await createItem(tx, ctx, { ...item, kind: "document", visibility: "brand" }, actionId);
    return { itemId: added.itemId, title: added.title };
  },
});

export const POSITIONING_TOOLS = [startPositioning, savePositioning];
