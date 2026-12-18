import "server-only";
import { z } from "zod";
import { appTool } from "@/lib/core";
import { beliefVersions, createBelief, describeCheck, enforceOf, getBelief, listBeliefs, updateBelief, type Belief } from "@/lib/policy";

/**
 * M3's beliefs tools: the brand's voice, values and rules. Anyone may read them (agents need them to work in the
 * brand's voice); changing them is write_knowledge, so only the owner, on the web, changes them directly and
 * everything else waits for the owner's approval. A rule's enforcement (price floor, banned suppliers) is what
 * policy checks every change against.
 */

const kind = z.enum(["voice", "value", "rule"]).describe("voice: how the brand speaks. value: what it stands for. rule: what it never does.");
const enforce = z
  .discriminatedUnion("type", [
    z.object({ type: z.literal("price_floor"), minPrice: z.union([z.string().trim().min(1).max(20), z.number().positive()]).describe("The lowest price allowed, like 30.00.") }),
    z.object({ type: z.literal("banned_supplier"), names: z.array(z.string().trim().min(1).max(200)).min(1).max(50) }),
    z.object({ type: z.literal("banned_words"), words: z.array(z.string().trim().min(1).max(60)).min(1).max(50) }),
  ])
  .nullable()
  .describe(
    "Rules only: what policy enforces. price_floor blocks any price under minPrice; banned_supplier blocks those suppliers; banned_words blocks those words in products and the brief. " +
      "null: the rule guides agents but blocks nothing.",
  );
const reason = z.string().max(500).optional().describe("Why, in one line. Shown to the owner on the approval card.");

const beliefOut = z.object({
  id: z.string(),
  kind,
  text: z.string(),
  enforce: enforce.describe("How it's enforced, or null."),
  enforced: z.string().nullable().describe("What enforcement does, in words."),
  active: z.boolean(),
  version: z.number(),
  updatedAt: z.string(),
});
const out = (b: Belief) => ({
  id: b.id,
  kind: b.kind,
  text: b.text,
  enforce: enforceOf(b.check),
  enforced: describeCheck(b.check),
  active: b.active,
  version: b.version,
  updatedAt: b.updatedAt.toISOString(),
});

export const BELIEF_GUIDANCE =
  "Write and act in the brand's voice, keep to its values, and never break a rule. Enforced rules block changes that " +
  "break them, for everyone; the others are still the brand's word, so follow them as strictly.";

export const listBeliefsTool = appTool({
  name: "list_beliefs",
  description: "List the brand's beliefs, the ones it holds now: voice, values and rules, with each rule's enforcement and version. Pass includeOff for ones turned off too.",
  input: z.object({ includeOff: z.boolean().optional() }),
  output: z.object({ beliefs: z.array(beliefOut), guidance: z.string() }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "brand",
  handler: async ({ includeOff }, { ctx, db: tx }) => ({ beliefs: (await listBeliefs(tx, ctx.brandId, { includeOff })).map(out), guidance: BELIEF_GUIDANCE }),
});

export const getBeliefTool = appTool({
  name: "get_belief",
  description: "Read one belief with every earlier version of it: who changed it, when, and what it said.",
  input: z.object({ beliefId: z.string().uuid() }),
  output: beliefOut.extend({
    versions: z.array(z.object({ version: z.number(), text: z.string(), enforced: z.string().nullable(), active: z.boolean(), by: z.string().nullable(), at: z.string() })),
  }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "brand",
  handler: async ({ beliefId }, { ctx, db: tx }) => ({
    ...out(await getBelief(tx, ctx.brandId, beliefId)),
    versions: (await beliefVersions(tx, beliefId)).map((v) => ({
      version: v.version,
      text: v.text,
      enforced: describeCheck(v.check),
      active: v.active,
      by: v.authorName,
      at: v.createdAt.toISOString(),
    })),
  }),
});

export const addBeliefTool = appTool({
  name: "add_belief",
  description:
    "Add a belief: one sentence of the brand's voice, a value, or a rule. Check list_beliefs first so it isn't there " +
    "already. Unless the owner adds it themselves, this waits for the owner's approval: if it does, say so and stop.",
  input: z.object({ kind, text: z.string().trim().min(1).max(500), enforce: enforce.optional(), reason }),
  output: z.object({ beliefId: z.string(), kind, text: z.string(), version: z.number() }),
  actionClass: "write_knowledge",
  scope: "brand:write",
  estCredits: 0,
  visibility: "brand",
  handler: async ({ reason: _reason, ...input }, { ctx, db: tx, actionId }) => {
    void _reason;
    return createBelief(tx, ctx, input, actionId);
  },
});

export const updateBeliefTool = appTool({
  name: "update_belief",
  description:
    "Change a belief: send only what changes (its words, its kind, its enforcement) with the baseVersion you read. " +
    "active: false turns it off (agents stop seeing it and policy stops enforcing it; the history stays), true turns " +
    "it back on. Unless the owner changes it themselves, this waits for the owner's approval.",
  input: z.object({
    beliefId: z.string().uuid(),
    baseVersion: z.number().int().positive().describe("The version you read. If it changed since, the edit is refused."),
    kind: kind.optional(),
    text: z.string().trim().min(1).max(500).optional(),
    enforce: enforce.optional().describe("Rules only. Leave out to keep it; null stops enforcing it."),
    active: z.boolean().optional(),
    reason,
  }),
  output: z.object({ beliefId: z.string(), version: z.number(), changed: z.boolean(), active: z.boolean() }),
  actionClass: "write_knowledge",
  scope: "brand:write",
  estCredits: 0,
  visibility: "brand",
  handler: async ({ reason: _reason, beliefId, ...input }, { ctx, db: tx, actionId }) => {
    void _reason;
    return updateBelief(tx, ctx, beliefId, input, actionId);
  },
});

export const BELIEF_TOOLS = [listBeliefsTool, getBeliefTool, addBeliefTool, updateBeliefTool];
