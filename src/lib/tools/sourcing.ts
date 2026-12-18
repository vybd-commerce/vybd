import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { schema, type Tx } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { saveDraft } from "@/lib/copy";
import { appTool, InvalidStateError } from "@/lib/core";
import { roleCan } from "@/lib/identity";
import { bannedWordsIn, listBeliefs } from "@/lib/policy";
import { listSuppliers } from "@/lib/products";
import { compareCandidates, composeRfq, SOURCING_METHOD } from "@/lib/sourcing";

/**
 * M4 supplier sourcing. The person's own Claude searches; start_supplier_search gives it the method and what the brand
 * has, compare_suppliers ranks what it found (banned suppliers out, targets checked, gaps listed), draft_rfq writes a
 * request for quote into the person's private drafts. Nothing here contacts a supplier, and choosing one goes through
 * create_supplier, which the owner approves. The brand's own supplier records stay owner-and-admin only.
 */

async function bannedSuppliers(tx: Tx, brandId: string) {
  return (await listBeliefs(tx, brandId)).flatMap((b) => (b.kind === "rule" && b.check?.type === "banned_supplier" ? b.check.names : []));
}

/** The brand's own supplier names, only for roles that may see supplier records. */
async function knownSuppliers(tx: Tx, ctx: Ctx) {
  return roleCan(ctx.role, "view_restricted") ? (await listSuppliers(tx, ctx, { limit: 200 })).map((s) => s.name) : [];
}

export const startSupplierSearch = appTool({
  name: "start_supplier_search",
  description: "Start finding suppliers for the brand. Returns the method, the products, banned suppliers and (owner and admins) the brand's current suppliers.",
  input: z.object({}),
  output: z.object({
    method: z.string(),
    products: z.array(z.string()),
    banned: z.array(z.string()),
    current: z.array(z.object({ name: z.string(), location: z.string().nullable(), minOrderQuantity: z.number().nullable(), leadTimeDays: z.number().nullable() })).optional(),
  }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async (_input, { ctx, db: tx }) => {
    const products = await tx
      .select({ title: schema.products.title })
      .from(schema.products)
      .where(and(eq(schema.products.brandId, ctx.brandId), eq(schema.products.status, "active")))
      .orderBy(schema.products.title)
      .limit(40);
    const sees = roleCan(ctx.role, "view_restricted");
    return {
      method: SOURCING_METHOD,
      products: products.map((p) => p.title),
      banned: await bannedSuppliers(tx, ctx.brandId),
      ...(sees
        ? {
            current: (await listSuppliers(tx, ctx, { limit: 50 })).map((s) => ({ name: s.name, location: s.location, minOrderQuantity: s.minOrderQuantity, leadTimeDays: s.leadTimeDays })),
          }
        : {}),
    };
  },
});

const money = z.number().min(0).max(1_000_000);

export const compareSuppliers = appTool({
  name: "compare_suppliers",
  description: "Rank supplier candidates against the brand's rules and targets: banned ones out, first-order cash, and what to ask each.",
  input: z.object({
    targetUnits: z.number().int().min(1).max(10_000_000).optional().describe("First order size"),
    targetUnitCost: money.optional(),
    maxLeadTimeDays: z.number().int().min(1).max(730).optional(),
    candidates: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(200),
          website: z.string().trim().max(500).optional(),
          location: z.string().trim().max(200).optional(),
          unitPrice: money.optional(),
          currency: z.string().trim().length(3).optional(),
          minOrderQuantity: z.number().int().min(1).max(10_000_000).optional(),
          leadTimeDays: z.number().int().min(0).max(730).optional(),
          sampleCost: money.optional(),
          certifications: z.string().trim().max(300).optional(),
        }),
      )
      .min(1)
      .max(10),
  }),
  output: z.object({
    ranked: z.array(
      z.object({ name: z.string(), firstOrderCash: z.number().optional(), problems: z.array(z.string()), flags: z.array(z.string()), missing: z.array(z.string()) }),
    ),
  }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async ({ candidates, ...targets }, { ctx, db: tx }) => ({
    ranked: compareCandidates(candidates, targets, { bannedSuppliers: await bannedSuppliers(tx, ctx.brandId), knownSuppliers: await knownSuppliers(tx, ctx) }),
  }),
});

export const draftRfq = appTool({
  name: "draft_rfq",
  description: "Write a request for quote to one supplier and save it to the person's private drafts. They send it themselves.",
  input: z.object({
    supplier: z.string().trim().min(1).max(200),
    need: z.string().trim().min(1).max(200).describe('e.g. "8 oz amber glass candle jars"'),
    specs: z.array(z.string().trim().min(1).max(300)).max(15).optional(),
    quantities: z.array(z.number().int().min(1).max(10_000_000)).min(1).max(4),
    targetUnitCost: money.optional(),
    neededBy: z.string().trim().max(100).optional().describe('e.g. "by 1 May"'),
    questions: z.array(z.string().trim().min(1).max(300)).max(10).optional(),
  }),
  output: z.object({ draftId: z.string(), title: z.string(), body: z.string() }),
  actionClass: "personal",
  scope: "brand:write",
  estCredits: 0,
  visibility: "private",
  private: true,
  compact: true,
  handler: async (input, { ctx, db: tx }) => {
    const banned = bannedWordsIn(input.supplier, await bannedSuppliers(tx, ctx.brandId));
    if (banned.length) throw new InvalidStateError(`${banned[0]} is on the brand's banned supplier list`);
    const [brand] = await tx.select({ name: schema.brands.name }).from(schema.brands).where(eq(schema.brands.id, ctx.brandId));
    const [me] = await tx.select({ name: schema.users.name, email: schema.users.email }).from(schema.users).where(eq(schema.users.id, ctx.principalId));
    const rfq = composeRfq({ ...input, brand: brand?.name ?? "our brand", sender: me?.name || me?.email || "The team" });
    const saved = await saveDraft(tx, ctx, { channel: "rfq", title: rfq.title, body: rfq.body, purpose: `To ${input.supplier}` });
    return { draftId: saved.draftId, ...rfq };
  },
});

export const SOURCING_TOOLS = [startSupplierSearch, compareSuppliers, draftRfq];
