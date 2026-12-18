import "server-only";
import { z } from "zod";
import { appTool } from "@/lib/core";
import { checkCopy, COPY_CHANNELS, COPY_METHOD, copyContext, copyRules, deleteDraft, getDraft, LIMITS, listDrafts, saveDraft, shareDraft } from "@/lib/copy";
import { getBrief } from "@/lib/knowledge";

/**
 * M4 copywriter tools. The person's own Claude writes; check_voice gives it the voice, the rules and the products
 * (no copy) or checks a piece of copy (our server checks words and numbers; Claude judges tone), save_draft keeps it
 * privately, list_drafts reads drafts back. Sharing and deleting are on the web only, by the author.
 */

const channel = z.enum(COPY_CHANNELS);
const check = { passed: z.boolean(), problems: z.array(z.string()), flags: z.array(z.string()) };

export const checkVoice = appTool({
  name: "check_voice",
  description: "Without body: the brand's voice, rules, products and a method for writing copy. With body: check that copy (banned words, prices, length).",
  input: z.object({
    channel,
    title: z.string().trim().max(300).optional().describe("Headline or email subject"),
    body: z.string().trim().min(1).max(10_000).optional(),
  }),
  output: z.object({
    method: z.string().optional(),
    brief: z.record(z.string(), z.unknown()).optional(),
    voice: z.array(z.string()).optional(),
    rules: z.array(z.string()).optional(),
    products: z.array(z.string()).optional(),
    limits: z.string().optional(),
    passed: z.boolean().optional(),
    problems: z.array(z.string()).optional(),
    flags: z.array(z.string()).optional(),
  }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async ({ channel, title, body }, { ctx, db: tx }) => {
    if (body) return checkCopy(channel, { title, body }, await copyRules(tx, ctx.brandId));
    const fields = ((await getBrief(tx, ctx.brandId))?.fields ?? {}) as Record<string, unknown>;
    const brief = Object.fromEntries(["name", "oneLiner", "customer", "positioning", "channels"].filter((k) => fields[k] != null).map((k) => [k, fields[k]]));
    const l = LIMITS[channel];
    const limits = [l.title && `${l.titleName} under ${l.title} characters`, l.body && `text under ${l.body}`].filter(Boolean).join("; ");
    return { method: COPY_METHOD, brief, ...(await copyContext(tx, ctx.brandId)), ...(limits ? { limits } : {}) };
  },
});

export const saveDraftTool = appTool({
  name: "save_draft",
  description: "Save copy to the person's private drafts (draftId: revise one). Returns how it checks against the brand's rules.",
  input: z.object({
    draftId: z.uuid().optional(),
    channel,
    title: z.string().trim().max(300).optional().describe("Headline or email subject"),
    body: z.string().trim().min(1).max(10_000),
    purpose: z.string().trim().max(200).optional().describe("What it's for"),
  }),
  output: z.object({ draftId: z.string(), ...check }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async (input, { ctx, db: tx }) => saveDraft(tx, ctx, input),
});

export const listDraftsTool = appTool({
  name: "list_drafts",
  description: "List the person's drafts and the team's shared ones, or read one in full (draftId).",
  input: z.object({
    draftId: z.uuid().optional(),
    channel: channel.optional(),
    limit: z.number().int().min(1).max(50).optional(),
    offset: z.number().int().min(0).optional(),
  }),
  output: z.object({
    total: z.number().optional(),
    drafts: z
      .array(z.object({ id: z.string(), channel: z.string(), title: z.string().nullable(), purpose: z.string().nullable(), start: z.string(), passed: z.boolean(), shared: z.boolean(), mine: z.boolean() }))
      .optional(),
    draft: z.object({ id: z.string(), channel: z.string(), title: z.string().nullable(), body: z.string(), purpose: z.string().nullable(), ...check }).optional(),
  }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async ({ draftId, channel, limit, offset }, { ctx, db: tx }) => {
    if (draftId) {
      const d = await getDraft(tx, ctx, draftId);
      return { draft: { id: d.id, channel: d.channel, title: d.title, body: d.body, purpose: d.purpose, ...d.check } };
    }
    const { total, drafts } = await listDrafts(tx, ctx, { channel, limit: limit ?? 20, offset });
    return {
      total,
      drafts: drafts.map((d) => ({
        id: d.id,
        channel: d.channel,
        title: d.title,
        purpose: d.purpose,
        start: d.body.length > 100 ? `${d.body.slice(0, 100)}…` : d.body,
        passed: d.check.passed,
        shared: !!d.sharedAt,
        mine: d.mine,
      })),
    };
  },
});

/** Web only, by the author: AI apps never share a person's copy with the team. */
export const shareDraftTool = appTool({
  name: "share_draft",
  description: "Share one of your drafts with the team, or make it private again.",
  input: z.object({ draftId: z.uuid(), shared: z.boolean() }),
  output: z.object({ shared: z.boolean(), changed: z.boolean() }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  surfaces: ["web"],
  peopleOnly: true,
  handler: async ({ draftId, shared }, { ctx, db: tx }) => shareDraft(tx, ctx, draftId, shared),
});

export const deleteDraftTool = appTool({
  name: "delete_draft",
  description: "Delete one of your drafts.",
  input: z.object({ draftId: z.uuid() }),
  output: z.object({ deleted: z.boolean() }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  surfaces: ["web"],
  peopleOnly: true,
  handler: async ({ draftId }, { ctx, db: tx }) => deleteDraft(tx, ctx, draftId),
});

export const COPY_TOOLS = [checkVoice, saveDraftTool, listDraftsTool, shareDraftTool, deleteDraftTool];
