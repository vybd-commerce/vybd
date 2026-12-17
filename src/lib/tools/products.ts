import "server-only";
import { z } from "zod";
import { appTool } from "@/lib/core";
import {
  createProduct,
  deleteProduct,
  findProducts,
  getProduct,
  MONEY,
  PRODUCT_STATUSES,
  updateProduct,
  WEIGHT_UNITS,
  type Product,
} from "@/lib/products";

/**
 * M2's product tools, Shopify-shaped. Reads are exact lookups: an agent quotes a price, SKU or stock level from
 * here, never from memory or from prose. Writes are write_knowledge, like every change to the brand's brain:
 * only the owner, on the web, changes products directly; anything else waits for the owner's approval.
 */

const money = z.string().trim().regex(MONEY, "an amount like 34 or 34.00");

const variantIn = z.object({
  options: z
    .array(z.string().trim().min(1).max(100))
    .max(3)
    .optional()
    .describe("Values for the product's options, in the same order, e.g. ['8 oz', 'Oak']. Leave out when the product has no options."),
  sku: z.string().trim().max(100).nullish(),
  barcode: z.string().trim().max(100).nullish(),
  price: money.describe("Selling price, e.g. '34.00'."),
  compareAtPrice: money.nullish().describe("The 'was' price, when on sale."),
  cost: money.nullish().describe("What one unit costs the brand. Only owners and admins see it."),
  inventoryQuantity: z.number().int().nullish().describe("Units in stock; leave out when not tracked."),
  weight: z.string().trim().regex(/^\d{1,7}(\.\d{1,3})?$/).nullish(),
  weightUnit: z.enum(WEIGHT_UNITS).nullish(),
  suppliers: z
    .array(
      z.object({
        supplierId: z.string().uuid().describe("From find_suppliers."),
        supplierSku: z.string().trim().max(100).nullish().describe("The supplier's own code for it."),
        unitCost: money.nullish().describe("What the supplier charges per unit, in the supplier's currency."),
      }),
    )
    .max(5)
    .optional()
    .describe("Who supplies it, main supplier first. Only owners and admins see suppliers. Leave it out to keep the variant's suppliers as they are; an empty list removes them."),
});

const productIn = z.object({
  title: z.string().trim().min(1).max(255),
  handle: z.string().trim().max(100).optional().describe("URL name, e.g. 'oak-ember-candle'. Made from the title when left out."),
  description: z.string().max(20_000).optional(),
  vendor: z.string().trim().max(255).nullish(),
  productType: z.string().trim().max(255).nullish().describe("e.g. 'Candle'."),
  tags: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  status: z.enum(PRODUCT_STATUSES).optional().describe("active (default), draft or archived."),
  options: z.array(z.string().trim().min(1).max(100)).max(3).optional().describe("Option names, e.g. ['Size', 'Scent']. At most three."),
  currency: z.string().trim().length(3).optional().describe("ISO code for every price on the product. Default USD."),
  variants: z.array(variantIn).min(1).max(100).describe("One per combination of option values. A product without options has one."),
});

const variantOut = z.object({
  id: z.string(),
  title: z.string(),
  options: z.array(z.string()),
  sku: z.string().nullable(),
  barcode: z.string().nullable(),
  price: z.string(),
  compareAtPrice: z.string().nullable(),
  cost: z.string().nullable(),
  inventoryQuantity: z.number().nullable(),
  weight: z.string().nullable(),
  weightUnit: z.enum(WEIGHT_UNITS).nullable(),
  suppliers: z
    .array(
      z.object({
        supplierId: z.string(),
        name: z.string(),
        supplierSku: z.string().nullable(),
        unitCost: z.string().nullable(),
        currency: z.string(),
        leadTimeDays: z.number().nullable(),
      }),
    )
    .describe("Main supplier first. Empty when there are none, or when you may not see them."),
});

const productOut = z.object({
  id: z.string(),
  title: z.string(),
  handle: z.string(),
  description: z.string(),
  vendor: z.string().nullable(),
  productType: z.string().nullable(),
  tags: z.array(z.string()),
  status: z.enum(PRODUCT_STATUSES),
  options: z.array(z.string()),
  currency: z.string(),
  source: z.string(),
  version: z.number(),
  updatedAt: z.string(),
  variants: z.array(variantOut),
});

/** A copy without one key: `reason` is for the approval card only; `externalId` stays inside agent-vybd. */
function without<T extends object, K extends keyof T>(o: T, key: K): Omit<T, K> {
  const copy = { ...o };
  delete copy[key];
  return copy;
}

const out = (p: Product) => ({ ...without(p, "externalId"), updatedAt: p.updatedAt.toISOString() });

/** Sent with every lookup, like search_knowledge's guidance: exact values, quoted as they are. */
export const PRODUCT_GUIDANCE = {
  found:
    "These are the brand's product records. Quote prices, SKUs and stock exactly as given, with the currency; don't " +
    "round or estimate. A null cost means you may not see it, not that it's zero; an empty suppliers list may mean the " +
    "same. A null stock means it isn't tracked.",
  none:
    "No product matches. Don't make up a product, price or SKU: say the brand has no such product on record, or ask " +
    "the founder. Try fewer or other words, or status 'any' to include drafts and archived products.",
};

export const findProductsTool = appTool({
  name: "find_products",
  description:
    "Look up the brand's products: exact records with each variant's SKU, price, stock and options. Use it for any " +
    "question about a product, price, SKU, size, scent or stock, and quote the values it returns. Every word in query " +
    "must appear (in a title, type, vendor, tag or SKU), so use one or two plain words like 'oak candle'. Give sku for " +
    "one exact SKU. Leave both out to list products. Active products only unless status is set.",
  input: z.object({
    query: z.string().trim().max(200).optional(),
    sku: z.string().trim().max(100).optional(),
    status: z.enum([...PRODUCT_STATUSES, "any"]).optional(),
    limit: z.number().int().min(1).max(100).optional().describe("Default 20."),
    offset: z.number().int().min(0).optional(),
  }),
  output: z.object({ total: z.number(), products: z.array(productOut), guidance: z.string() }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  // Owners and admins also get costs; the runtime narrows the reply to the strictest it actually used.
  visibility: "restricted",
  handler: async (f, { ctx, db: tx }) => {
    const { total, products } = await findProducts(tx, ctx, f);
    return { total, products: products.map(out), guidance: products.length ? PRODUCT_GUIDANCE.found : PRODUCT_GUIDANCE.none };
  },
});

export const getProductTool = appTool({
  name: "get_product",
  description: "Read one product with all its variants, by id or handle.",
  input: z.object({ product: z.string().trim().min(1).max(100).describe("The product's id or handle.") }),
  output: productOut.extend({ guidance: z.string() }),
  actionClass: "read",
  scope: "brand:read",
  estCredits: 0,
  visibility: "restricted",
  handler: async ({ product }, { ctx, db: tx }) => ({ ...out(await getProduct(tx, ctx, product)), guidance: PRODUCT_GUIDANCE.found }),
});

const reason = z.string().max(500).optional().describe("Why, in one line. Shown to the owner on the approval card.");

export const createProductTool = appTool({
  name: "create_product",
  description:
    "Add a product with its variants, Shopify-style. Check with find_products first that it isn't there already. " +
    "Unless the owner adds it themselves, this waits for the owner's approval: if it does, say so and stop; don't retry.",
  input: productIn.extend({ reason }),
  output: z.object({ productId: z.string(), title: z.string(), handle: z.string(), version: z.number() }),
  actionClass: "write_knowledge",
  scope: "brand:write",
  estCredits: 0,
  visibility: "brand",
  handler: async (input, { ctx, db: tx, actionId }) => createProduct(tx, ctx, without(input, "reason"), actionId),
});

export const updateProductTool = appTool({
  name: "update_product",
  description:
    "Replace a product with its new full description: send every field and every variant you want it to have " +
    "(read it with get_product, change what's needed, send it all back with baseVersion). Variants left out are " +
    "removed. Unless the owner edits it themselves, this waits for the owner's approval.",
  input: productIn.extend({
    productId: z.string().uuid(),
    baseVersion: z.number().int().positive().describe("The version you read. If it changed since, the edit is refused."),
    reason,
  }),
  output: z.object({ productId: z.string(), title: z.string(), version: z.number(), changed: z.boolean() }),
  actionClass: "write_knowledge",
  scope: "brand:write",
  estCredits: 0,
  visibility: "brand",
  handler: async (input, { ctx, db: tx, actionId }) => updateProduct(tx, ctx, input.productId, without(without(input, "reason"), "productId"), actionId),
});

export const deleteProductTool = appTool({
  name: "delete_product",
  description:
    "Delete a product, its variants and its history, for good. To hide it instead, update it with status 'archived'. " +
    "Unless the owner deletes it themselves, this waits for the owner's approval.",
  input: z.object({ productId: z.string().uuid(), reason }),
  output: z.object({ productId: z.string(), title: z.string() }),
  actionClass: "write_knowledge",
  scope: "brand:write",
  estCredits: 0,
  visibility: "brand",
  handler: async ({ productId }, { ctx, db: tx }) => deleteProduct(tx, ctx, productId),
});

export const PRODUCT_TOOLS = [findProductsTool, getProductTool, createProductTool, updateProductTool, deleteProductTool];
