import "server-only";
import { z } from "zod";
import { appTool } from "@/lib/core";
import { createSupplier, deleteSupplier, getSupplier, listSuppliers, updateSupplier, type Supplier } from "@/lib/products";

/**
 * The brand's suppliers. Reading them is for the owner and admins (procurement terms and costs); anyone may propose
 * a change, which, like every change to the brand's brain, the owner approves unless they make it themselves on the
 * web. The brand's banned-supplier rules block adding or renaming to a banned name, for everyone.
 */

const supplierIn = z.object({
  name: z.string().trim().min(1).max(200),
  contact: z.string().trim().max(500).nullish().describe("Who to talk to and how: a person, an email, a phone number."),
  website: z.string().trim().max(500).nullish(),
  location: z.string().trim().max(200).nullish().describe("Where it ships from."),
  leadTimeDays: z.number().int().min(0).max(3650).nullish().describe("Days from order to delivery, typically."),
  minOrderQuantity: z.number().int().min(0).nullish().describe("The smallest order it accepts, in units."),
  currency: z.string().trim().length(3).optional().describe("The currency its prices are in. Default USD."),
  notes: z.string().max(5000).optional().describe("Terms, quality, anything worth knowing."),
});

const supplierOut = z.object({
  id: z.string(),
  name: z.string(),
  contact: z.string().nullable(),
  website: z.string().nullable(),
  location: z.string().nullable(),
  leadTimeDays: z.number().nullable(),
  minOrderQuantity: z.number().nullable(),
  currency: z.string(),
  notes: z.string(),
  version: z.number(),
  updatedAt: z.string(),
  variantCount: z.number().describe("How many product variants it supplies."),
});

/** The input without `reason`, which is for the approval card only. */
function details<T extends { reason?: string }>(input: T): Omit<T, "reason"> {
  const copy = { ...input };
  delete copy.reason;
  return copy;
}

const out = (s: Supplier) => ({ ...s, updatedAt: s.updatedAt.toISOString() });
const reason = z.string().max(500).optional().describe("Why, in one line. Shown to the owner on the approval card.");

export const SUPPLIER_GUIDANCE =
  "These are the brand's supplier records. Quote lead times, minimum orders and costs as given; a null means it isn't " +
  "recorded, not zero. Don't contact a supplier or place an order on the brand's behalf.";

export const findSuppliers = appTool({
  name: "find_suppliers",
  description:
    "List the brand's suppliers, or find them by words in their name, location, contact or notes: lead time, minimum " +
    "order, currency and how many variants each supplies. Owners and admins only.",
  input: z.object({ query: z.string().trim().max(200).optional(), limit: z.number().int().min(1).max(200).optional() }),
  output: z.object({ suppliers: z.array(supplierOut), guidance: z.string() }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "restricted",
  handler: async ({ query, limit }, { ctx, db: tx }) => ({ suppliers: (await listSuppliers(tx, ctx, { query, limit })).map(out), guidance: SUPPLIER_GUIDANCE }),
});

export const getSupplierTool = appTool({
  name: "get_supplier",
  description: "Read one supplier, by id or exact name, with every product variant it supplies (its code and unit cost for each). Owners and admins only.",
  input: z.object({ supplier: z.string().trim().min(1).max(200).describe("The supplier's id or name.") }),
  output: supplierOut.extend({
    supplies: z.array(
      z.object({
        productId: z.string(),
        productTitle: z.string(),
        variantTitle: z.string(),
        sku: z.string().nullable(),
        supplierSku: z.string().nullable(),
        unitCost: z.string().nullable(),
        main: z.boolean().describe("This supplier is the variant's main one."),
      }),
    ),
    guidance: z.string(),
  }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "restricted",
  handler: async ({ supplier }, { ctx, db: tx }) => {
    const s = await getSupplier(tx, ctx, supplier);
    return { ...out(s), supplies: s.supplies, guidance: SUPPLIER_GUIDANCE };
  },
});

export const createSupplierTool = appTool({
  name: "create_supplier",
  description:
    "Add a supplier to the brand's records. Check find_suppliers first. To say which products it supplies, update those " +
    "products (update_product, each variant's suppliers). Unless the owner adds it themselves, this waits for the owner's " +
    "approval: if it does, say so and stop; don't retry.",
  input: supplierIn.extend({ reason }),
  output: z.object({ supplierId: z.string(), name: z.string(), version: z.number() }),
  actionClass: "write_knowledge",
  scope: "brand:write",
  estCredits: 0,
  visibility: "restricted",
  handler: async (input, { ctx, db: tx }) => createSupplier(tx, ctx, details(input)),
});

export const updateSupplierTool = appTool({
  name: "update_supplier",
  description:
    "Replace a supplier's details with the ones sent: send every field (read it with get_supplier first) and its " +
    "baseVersion. Unless the owner edits it themselves, this waits for the owner's approval.",
  input: supplierIn.extend({
    supplierId: z.string().uuid(),
    baseVersion: z.number().int().positive().describe("The version you read. If it changed since, the edit is refused."),
    reason,
  }),
  output: z.object({ supplierId: z.string(), name: z.string(), version: z.number(), changed: z.boolean() }),
  actionClass: "write_knowledge",
  scope: "brand:write",
  estCredits: 0,
  visibility: "restricted",
  handler: async (input, { ctx, db: tx }) => updateSupplier(tx, ctx, input.supplierId, details(input)),
});

export const deleteSupplierTool = appTool({
  name: "delete_supplier",
  description:
    "Delete a supplier. Its links to products are removed; the products stay. Unless the owner deletes it themselves, " +
    "this waits for the owner's approval.",
  input: z.object({ supplierId: z.string().uuid(), reason }),
  output: z.object({ supplierId: z.string(), name: z.string(), unlinkedVariants: z.number() }),
  actionClass: "write_knowledge",
  scope: "brand:write",
  estCredits: 0,
  visibility: "restricted",
  handler: async ({ supplierId }, { ctx, db: tx }) => deleteSupplier(tx, ctx, supplierId),
});

export const SUPPLIER_TOOLS = [findSuppliers, getSupplierTool, createSupplierTool, updateSupplierTool, deleteSupplierTool];
