import "server-only";
import { z } from "zod";
import { appTool, withBrand } from "@/lib/core";
import { briefFields } from "@/lib/interviews";
import { checkPersonaQuotes, deletePersona, getPersona, interviewQuotes, listPersonas, PERSONA_METHOD, savePersona, sharePersona, type PersonaQuote } from "@/lib/personas";

/**
 * M4 audience personas. start_personas gives Claude the method, the brief's customer and the person's interview
 * quotes; save_persona checks every quote (in an interview, or on its review page) before keeping the persona
 * privately. Share and delete are web-only.
 */

const BRIEF_KEYS = ["customer", "problem", "alternative", "price", "channels"] as const;
const line = z.string().trim().min(1).max(300);

export const startPersonas = appTool({
  name: "start_personas",
  description: "Start drawing buyer personas: the method, the brief's customer, interview quotes and existing personas. personaId: one in full.",
  input: z.object({ personaId: z.uuid().optional() }),
  output: z.object({
    method: z.string().optional(),
    brief: z.record(z.string(), z.unknown()).optional(),
    interviewQuotes: z.array(z.object({ who: z.string(), quote: z.string() })).optional(),
    personas: z.array(z.object({ id: z.string(), name: z.string(), summary: z.string(), mine: z.boolean(), shared: z.boolean() })).optional(),
    persona: z.record(z.string(), z.unknown()).optional(),
  }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async ({ personaId }, { ctx, db: tx }) => {
    if (personaId) {
      const p = await getPersona(tx, ctx, personaId);
      return { persona: { id: p.id, name: p.name, summary: p.summary, situation: p.situation, goals: p.goals, frustrations: p.frustrations, buysWhere: p.buysWhere, pays: p.pays, quotes: p.quotes } };
    }
    const brief = await briefFields(tx, ctx.brandId);
    const { personas } = await listPersonas(tx, ctx, { limit: 20 });
    return {
      method: PERSONA_METHOD,
      brief: Object.fromEntries(BRIEF_KEYS.filter((k) => brief[k] != null).map((k) => [k, brief[k]])),
      interviewQuotes: (await interviewQuotes(tx, ctx)).quotes,
      personas: personas.map((p) => ({ id: p.id, name: p.name, summary: p.summary, mine: p.mine, shared: !!p.sharedAt })),
    };
  },
});

type Checked = { checkedQuotes: PersonaQuote[] };

export const savePersonaTool = appTool({
  name: "save_persona",
  description: "Save a buyer persona to the person's private personas (personaId: revise one). Every quote is checked first.",
  input: z.object({
    personaId: z.uuid().optional(),
    name: z.string().trim().min(1).max(100).describe('e.g. "The label reader"'),
    summary: z.string().trim().min(1).max(500),
    situation: z.string().trim().max(500).optional(),
    goals: z.array(line).max(8).optional(),
    frustrations: z.array(line).max(8).optional(),
    buysWhere: z.string().trim().max(300).optional(),
    pays: z.string().trim().max(300).optional().describe("What they pay today"),
    quotes: z
      .array(z.object({ text: z.string().trim().min(1).max(500), source: z.union([z.literal("interview"), z.url()]).describe('"interview" or the review page') }))
      .max(12)
      .optional(),
  }),
  output: z.object({ personaId: z.string(), quotes: z.number() }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  // Loading review pages is slow, so quotes are checked before the transaction opens. Nothing is saved if one fails.
  prepare: async (input, ctx) => ({
    ...input,
    checkedQuotes: await withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, (tx) => checkPersonaQuotes(tx, ctx, input.quotes ?? [])),
  }),
  handler: async (input, { ctx, db: tx }) => {
    const quotes = (input as typeof input & Checked).checkedQuotes ?? [];
    return { ...(await savePersona(tx, ctx, { ...input, quotes })), quotes: quotes.length };
  },
});

/** Web only, by the author: AI apps never share a person's personas. */
export const sharePersonaTool = appTool({
  name: "share_persona",
  description: "Share one of your personas with the team, or make it private again.",
  input: z.object({ personaId: z.uuid(), shared: z.boolean() }),
  output: z.object({ shared: z.boolean(), changed: z.boolean() }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  surfaces: ["web"],
  peopleOnly: true,
  handler: async ({ personaId, shared }, { ctx, db: tx }) => sharePersona(tx, ctx, personaId, shared),
});

export const deletePersonaTool = appTool({
  name: "delete_persona",
  description: "Delete one of your personas.",
  input: z.object({ personaId: z.uuid() }),
  output: z.object({ deleted: z.boolean() }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  surfaces: ["web"],
  peopleOnly: true,
  handler: async ({ personaId }, { ctx, db: tx }) => deletePersona(tx, ctx, personaId),
});

export const PERSONA_TOOLS = [startPersonas, savePersonaTool, sharePersonaTool, deletePersonaTool];
