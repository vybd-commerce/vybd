import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { schema, type Tx } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { appTool, InvalidStateError, NotFoundError } from "@/lib/core";
import { BRIEF_FIELDS, briefFieldsSchema, getBrief, INTERVIEW_METHOD_BRIEF, isUsable, mergeBrief, missingFields } from "@/lib/knowledge";

/**
 * The brief tools (P0-9): the same four tools serve the web agent and Claude/ChatGPT over MCP.
 * Reads and proposals run straight away; writing the brief is write_knowledge, so it asks by default,
 * and always asks over MCP.
 */

const fieldList = BRIEF_FIELDS.join(", ");

const change = z.object({ field: z.enum(BRIEF_FIELDS), from: z.unknown(), to: z.unknown() });
const briefOut = z.object({
  version: z.number(),
  fields: briefFieldsSchema,
  usable: z.boolean(),
  missing: z.array(z.enum(BRIEF_FIELDS)),
});

/**
 * Where a brief version came from, for the version history: whoever proposed the change, not whoever approved it.
 * An approved change runs with the approver as actor, so the proposer is read from the Action.
 */
async function sourceOf(tx: Tx, ctx: Ctx, actionId?: string) {
  let proposer: { surface: string; actorKind: string } = { surface: ctx.surface, actorKind: ctx.actor.kind };
  if (actionId) {
    const [a] = await tx
      .select({ surface: schema.actions.surface, actorKind: schema.actions.actorKind })
      .from(schema.actions)
      .where(eq(schema.actions.id, actionId));
    if (a) proposer = a;
  }
  if (proposer.surface === "mcp") return "mcp" as const;
  return proposer.actorKind === "agent" ? ("agent" as const) : ("user_edit" as const);
}

async function current(tx: Parameters<typeof getBrief>[0], brandId: string) {
  const brief = await getBrief(tx, brandId);
  if (!brief) throw new NotFoundError("This brand has no brief yet");
  return brief;
}

export const getBrandContext = appTool({
  name: "get_brand_context",
  description:
    "Call this first in any conversation about the brand. Returns the brand's name and stage, the business it belongs to, its current Brand Brief, " +
    "its voice, values and hard rules, and which brief fields are still missing. Treat it as the source of truth.",
  input: z.object({}),
  output: z.object({
    brand: z.object({ name: z.string(), stage: z.string() }),
    business: z.object({ id: z.string(), name: z.string() }).nullable(),
    brief: briefOut,
    voice: z.array(z.string()),
    values: z.array(z.string()),
    rules: z.array(z.string()),
  }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "brand",
  handler: async (_input, { ctx, db: tx }) => {
    const [brand] = await tx.select().from(schema.brands).where(eq(schema.brands.id, ctx.brandId));
    if (!brand) throw new NotFoundError("Brand not found");
    const [business] = await tx
      .select({ id: schema.businesses.id, name: schema.businesses.name })
      .from(schema.businesses)
      .where(eq(schema.businesses.id, brand.businessId));
    const brief = await current(tx, ctx.brandId);
    const beliefs = await tx
      .select({ kind: schema.beliefs.kind, text: schema.beliefs.text })
      .from(schema.beliefs)
      .where(and(eq(schema.beliefs.brandId, ctx.brandId), eq(schema.beliefs.active, true)));
    const of = (k: string) => beliefs.filter((b) => b.kind === k).map((b) => b.text);
    return {
      brand: { name: brand.name, stage: brand.stage },
      business: business ?? null,
      brief: { version: brief.version, fields: brief.fields, usable: isUsable(brief.fields), missing: missingFields(brief.fields) },
      voice: of("voice"),
      values: of("value"),
      rules: of("rule"),
    };
  },
});

export const getBriefTool = appTool({
  name: "get_brief",
  description: `Get the Brand Brief: its fields (${fieldList}), version, whether it's usable (has one-liner, customer and positioning) and which fields are missing. Pass a version to read an older one.`,
  input: z.object({ version: z.number().int().positive().optional().describe("An older version to read. Omit for the latest.") }),
  output: briefOut.extend({ source: z.string(), updatedAt: z.string() }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "brand",
  handler: async ({ version }, { ctx, db: tx }) => {
    const brief = await getBrief(tx, ctx.brandId, version);
    if (!brief) throw new NotFoundError(version ? `There is no brief version ${version}` : "This brand has no brief yet");
    return {
      version: brief.version,
      fields: brief.fields,
      usable: isUsable(brief.fields),
      missing: missingFields(brief.fields),
      source: brief.source,
      updatedAt: brief.createdAt.toISOString(),
    };
  },
});

export const proposeBriefEdit = appTool({
  name: "propose_brief_edit",
  description:
    "Show what a brief edit would change, without saving anything. Returns each changed field with its old and new value, " +
    "against the current version. Use it to check an edit with the founder before calling update_brief.",
  input: z.object({ fields: briefFieldsSchema.describe("Fields to change. Omit fields you aren't changing; arrays replace.") }),
  output: z.object({ baseVersion: z.number(), changes: z.array(change) }),
  actionClass: "draft",
  scope: "brand:read",
  estCredits: 0,
  visibility: "brand",
  handler: async ({ fields }, { ctx, db: tx }) => {
    const brief = await current(tx, ctx.brandId);
    return { baseVersion: brief.version, changes: mergeBrief(brief.fields, fields).changes };
  },
});

export const updateBrief = appTool({
  name: "update_brief",
  description:
    `Save changes to the Brand Brief as a new version. Only include fields that changed; send the complete new value ` +
    `(arrays replace; an empty value clears the field). Fields: ${fieldList}. Pass baseVersion (from get_brief or ` +
    `propose_brief_edit) so an edit made against an old version is refused instead of overwriting newer changes. ` +
    `This usually needs the owner's approval: if it does, say so and stop; don't retry.`,
  input: z.object({
    fields: briefFieldsSchema.describe("Fields to change."),
    baseVersion: z.number().int().positive().optional().describe("The version this edit was made against."),
    reason: z.string().max(500).optional().describe("Why, in one line. Shown to the owner on the approval card."),
  }),
  output: z.object({ version: z.number(), changes: z.array(change) }),
  actionClass: "write_knowledge",
  scope: "brand:write",
  estCredits: 0,
  visibility: "brand",
  handler: async ({ fields, baseVersion }, { ctx, db: tx, actionId }) => {
    const brief = await current(tx, ctx.brandId);
    // Checked when the edit runs, which for an approved edit can be days after it was proposed.
    if (baseVersion !== undefined && baseVersion !== brief.version) {
      throw new InvalidStateError(`The brief changed since version ${baseVersion} (now version ${brief.version}). Read it again and redo the edit.`);
    }
    const merged = mergeBrief(brief.fields, fields);
    if (!merged.changes.length) return { version: brief.version, changes: [] };
    const version = brief.version + 1;
    await tx.insert(schema.briefVersions).values({
      brandId: ctx.brandId,
      version,
      fields: merged.fields,
      source: await sourceOf(tx, ctx, actionId),
      authorId: ctx.principalId,
      actionId: actionId ?? null,
    });
    return { version, changes: merged.changes };
  },
});

export const shapeBrand = appTool({
  name: "shape_brand",
  description:
    "Start or continue shaping the brand with the founder: returns the interview method, what's already decided and what's missing. " +
    "Call it when they want to develop their idea, fill in the brief or work on one part of it.",
  input: z.object({}),
  output: z.object({ method: z.string(), brief: briefOut }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "brand",
  // Our own chat agent has its own prompt; this is for Claude and ChatGPT.
  surfaces: ["mcp"],
  compact: true,
  handler: async (_input, { ctx, db: tx }) => {
    const brief = await current(tx, ctx.brandId);
    return {
      method: INTERVIEW_METHOD_BRIEF,
      brief: { version: brief.version, fields: brief.fields, usable: isUsable(brief.fields), missing: missingFields(brief.fields) },
    };
  },
});

export const BRIEF_TOOLS = [getBrandContext, shapeBrand, getBriefTool, proposeBriefEdit, updateBrief];
