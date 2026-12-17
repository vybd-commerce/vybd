import "server-only";
import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import type { Ctx, MemberRole } from "@/lib/contracts";
import { InvalidStateError, NotFoundError } from "@/lib/core";
import { roleCan } from "@/lib/identity";
import { bannedSupplierNames } from "./suppliers";

/**
 * M2's product records, shaped like Shopify's: a product, up to three option names, and one variant per
 * combination of option values, each with its own SKU, price and stock. These are exact facts an agent looks up
 * (find_products, get_product) instead of reading them out of prose, so prices and SKUs are never paraphrased.
 * Every function runs in a brand-scoped transaction; writes come only from the product tools, through the runner.
 * A variant's cost is shown only to roles that see restricted knowledge (owner and admins).
 */

export const PRODUCT_STATUSES = ["active", "draft", "archived"] as const;
export const WEIGHT_UNITS = ["g", "kg", "oz", "lb"] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];
export type WeightUnit = (typeof WEIGHT_UNITS)[number];

/** Money as a string with two decimals ("34.00"): exact, the way Shopify sends it. */
export const MONEY = /^\d{1,10}(\.\d{1,2})?$/;

export interface VariantInput {
  /** Values for the product's options, in order. Leave empty for a product without options. */
  options?: string[];
  sku?: string | null;
  barcode?: string | null;
  price: string;
  compareAtPrice?: string | null;
  cost?: string | null;
  inventoryQuantity?: number | null;
  weight?: string | null;
  weightUnit?: WeightUnit | null;
  externalId?: string | null;
  /** Who supplies it, main supplier first (owners and admins only; see products/suppliers.ts). */
  suppliers?: VariantSupplierInput[];
}

export interface VariantSupplierInput {
  supplierId: string;
  /** The supplier's own code for it. */
  supplierSku?: string | null;
  /** What the supplier charges per unit, in the supplier's currency. */
  unitCost?: string | null;
}

export interface VariantSupplier {
  supplierId: string;
  name: string;
  supplierSku: string | null;
  unitCost: string | null;
  currency: string;
  leadTimeDays: number | null;
}

export interface ProductInput {
  title: string;
  handle?: string;
  description?: string;
  vendor?: string | null;
  productType?: string | null;
  tags?: string[];
  status?: ProductStatus;
  /** Option names, at most three, e.g. ["Size", "Scent"]. */
  options?: string[];
  currency?: string;
  source?: string;
  externalId?: string | null;
  variants: VariantInput[];
}

export interface Variant {
  id: string;
  title: string;
  options: string[];
  sku: string | null;
  barcode: string | null;
  price: string;
  compareAtPrice: string | null;
  /** Null for viewers who may not see costs, as well as when it isn't set. */
  cost: string | null;
  inventoryQuantity: number | null;
  weight: string | null;
  weightUnit: WeightUnit | null;
  /** Main supplier first. Empty for viewers who may not see suppliers, as well as when none is set. */
  suppliers: VariantSupplier[];
}

export interface Product {
  id: string;
  title: string;
  handle: string;
  description: string;
  vendor: string | null;
  productType: string | null;
  tags: string[];
  status: ProductStatus;
  options: string[];
  currency: string;
  source: string;
  externalId: string | null;
  version: number;
  updatedAt: Date;
  variants: Variant[];
}

const clean = (s: string | null | undefined) => (s ?? "").trim();
const orNull = (s: string | null | undefined) => clean(s) || null;

/** A URL-safe handle from a title, like Shopify's: "Oak & Ember Candle" → "oak-ember-candle". */
export function handleOf(title: string) {
  return (
    title
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "product"
  );
}

const money = (label: string, v: string | null | undefined, required = false) => {
  const s = clean(v);
  if (!s) {
    if (required) throw new InvalidStateError(`${label} is required`);
    return null;
  }
  if (!MONEY.test(s)) throw new InvalidStateError(`${label} "${s}" isn't an amount like 34 or 34.00`);
  return Number(s).toFixed(2);
};

/** Checks a product the way Shopify would, and returns it tidied. Throws InvalidStateError with a plain reason. */
export function normalize(input: ProductInput) {
  const title = clean(input.title);
  if (!title) throw new InvalidStateError("A product needs a title");
  const options = (input.options ?? []).map(clean).filter(Boolean);
  if (options.length > 3) throw new InvalidStateError("A product has at most three options (like Size, Scent, Color)");
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) throw new InvalidStateError("Option names must be different");
  if (!input.variants.length) throw new InvalidStateError("A product needs at least one variant, with a price");
  if (input.variants.length > 100) throw new InvalidStateError("A product has at most 100 variants");
  const currency = clean(input.currency || "USD").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new InvalidStateError(`Currency "${currency}" isn't a three-letter code like USD`);

  const combos = new Set<string>();
  const skus = new Set<string>();
  const variants = input.variants.map((v, n) => {
    const at = input.variants.length > 1 ? `Variant ${n + 1}: ` : "";
    const values = (v.options ?? []).map(clean);
    if (values.length !== options.length || values.some((x) => !x)) {
      throw new InvalidStateError(
        options.length ? `${at}give a value for each option (${options.join(", ")})` : `${at}this product has no options, so its variant takes no option values`,
      );
    }
    const combo = values.join(" / ").toLowerCase();
    if (combos.has(combo)) throw new InvalidStateError(`Two variants are both "${values.join(" / ") || "Default"}"`);
    combos.add(combo);
    const sku = orNull(v.sku);
    if (sku) {
      if (skus.has(sku)) throw new InvalidStateError(`SKU ${sku} is used by two variants`);
      skus.add(sku);
    }
    const qty = v.inventoryQuantity ?? null;
    if (qty !== null && (!Number.isInteger(qty) || Math.abs(qty) > 1e9)) throw new InvalidStateError(`${at}stock must be a whole number`);
    const weight = clean(v.weight);
    if (weight && !/^\d{1,7}(\.\d{1,3})?$/.test(weight)) throw new InvalidStateError(`${at}weight "${weight}" isn't a number`);
    const supplied = v.suppliers ?? [];
    if (supplied.length > 5) throw new InvalidStateError(`${at}at most five suppliers per variant`);
    if (new Set(supplied.map((x) => x.supplierId)).size !== supplied.length) throw new InvalidStateError(`${at}the same supplier is listed twice`);
    return {
      position: n + 1,
      title: values.join(" / ") || "Default",
      option1: values[0] ?? null,
      option2: values[1] ?? null,
      option3: values[2] ?? null,
      sku,
      barcode: orNull(v.barcode),
      price: money(`${at}price`, v.price, true)!,
      compareAtPrice: money(`${at}compare-at price`, v.compareAtPrice),
      cost: money(`${at}cost`, v.cost),
      inventoryQuantity: qty,
      weight: weight || null,
      weightUnit: weight ? (v.weightUnit ?? "g") : null,
      externalId: orNull(v.externalId),
      suppliers: supplied.map((x) => ({
        supplierId: clean(x.supplierId),
        supplierSku: orNull(x.supplierSku),
        unitCost: money(`${at}supplier cost`, x.unitCost),
      })),
    };
  });

  return {
    product: {
      title,
      handle: handleOf(clean(input.handle) || title),
      description: clean(input.description),
      vendor: orNull(input.vendor),
      productType: orNull(input.productType),
      tags: [...new Set((input.tags ?? []).map(clean).filter(Boolean))],
      status: input.status ?? ("active" as const),
      options,
      currency,
      source: clean(input.source) || "manual",
      externalId: orNull(input.externalId),
    },
    variants,
  };
}

export type Normalized = ReturnType<typeof normalize>;

/**
 * An editor who can't see costs sends none; each variant keeps the cost it had (matched by SKU, then by option
 * values). Used when the edit runs and when its approval card is drawn, so the card shows what will happen.
 * `cur` must be read with costs visible.
 */
export function keepHiddenCosts(n: Normalized, cur: Product, editorRole: MemberRole) {
  if (roleCan(editorRole, "view_restricted")) return;
  for (const v of n.variants) {
    const was = cur.variants.find((o) => (v.sku && o.sku === v.sku) || o.title.toLowerCase() === v.title.toLowerCase());
    v.cost = was?.cost ?? null;
    // Suppliers are hidden the same way, so they're kept the same way.
    v.suppliers = (was?.suppliers ?? []).map((x) => ({ supplierId: x.supplierId, supplierSku: x.supplierSku, unitCost: x.unitCost }));
  }
}
/**
 * A variant sent without a suppliers list keeps the suppliers it had (an empty list removes them), so an edit that
 * doesn't mention suppliers never drops them. Matched like keepHiddenCosts: by SKU, then by option values.
 * `cur` must be read with suppliers visible. Used by the edit and by its approval card.
 */
export function keepOmittedSuppliers(input: ProductInput, cur: Product): ProductInput {
  return {
    ...input,
    variants: input.variants.map((v) => {
      if (v.suppliers !== undefined) return v;
      const title = (v.options ?? []).map(clean).join(" / ").toLowerCase() || "default";
      const was = cur.variants.find((o) => (clean(v.sku) && o.sku === clean(v.sku)) || o.title.toLowerCase() === title);
      return { ...v, suppliers: (was?.suppliers ?? []).map((x) => ({ supplierId: x.supplierId, supplierSku: x.supplierSku, unitCost: x.unitCost })) };
    }),
  };
}

type ProductRow = typeof schema.products.$inferSelect;
type VariantRow = typeof schema.productVariants.$inferSelect;
type LinkRow = VariantSupplier & { variantId: string; position: number };

/** Supplier links for a set of variants, main supplier first. */
async function linksOf(tx: Tx, variantIds: string[]): Promise<LinkRow[]> {
  if (!variantIds.length) return [];
  const L = schema.variantSuppliers;
  const S = schema.suppliers;
  return tx
    .select({
      variantId: L.variantId,
      position: L.position,
      supplierId: L.supplierId,
      name: S.name,
      supplierSku: L.supplierSku,
      unitCost: L.unitCost,
      currency: S.currency,
      leadTimeDays: S.leadTimeDays,
    })
    .from(L)
    .innerJoin(S, eq(S.id, L.supplierId))
    .where(inArray(L.variantId, variantIds))
    .orderBy(asc(L.position));
}

function shape(p: ProductRow, vs: VariantRow[], role: MemberRole, links: LinkRow[] = []): Product {
  const seesCost = roleCan(role, "view_restricted");
  return {
    id: p.id,
    title: p.title,
    handle: p.handle,
    description: p.description,
    vendor: p.vendor,
    productType: p.productType,
    tags: p.tags,
    status: p.status,
    options: p.options,
    currency: p.currency,
    source: p.source,
    externalId: p.externalId,
    version: p.version,
    updatedAt: p.updatedAt,
    variants: vs
      .sort((a, b) => a.position - b.position)
      .map((v) => ({
        id: v.id,
        title: v.title,
        options: [v.option1, v.option2, v.option3].filter((x): x is string => x !== null),
        sku: v.sku,
        barcode: v.barcode,
        price: v.price,
        compareAtPrice: v.compareAtPrice,
        cost: seesCost ? v.cost : null,
        inventoryQuantity: v.inventoryQuantity,
        weight: v.weight,
        weightUnit: v.weightUnit,
        suppliers: seesCost
          ? links.filter((l) => l.variantId === v.id).map(({ supplierId, name, supplierSku, unitCost, currency, leadTimeDays }) => ({ supplierId, name, supplierSku, unitCost, currency, leadTimeDays }))
          : [],
      })),
  };
}

/** What a version keeps: everything, costs included (history is read through shape(), which hides them). */
const snapshotOf = (n: Normalized) => ({ ...n.product, variants: n.variants });

async function assertFree(tx: Tx, brandId: string, n: Normalized, exceptId?: string) {
  const [taken] = await tx
    .select({ id: schema.products.id, title: schema.products.title })
    .from(schema.products)
    .where(and(eq(schema.products.brandId, brandId), eq(schema.products.handle, n.product.handle)));
  if (taken && taken.id !== exceptId) {
    throw new InvalidStateError(`The handle "${n.product.handle}" is already used by "${taken.title}". Give this product another handle or title.`);
  }
  // Every linked supplier must be the brand's, and not on a banned supplier list.
  const ids = [...new Set(n.variants.flatMap((v) => v.suppliers.map((x) => x.supplierId)))];
  if (ids.length) {
    const found = await tx
      .select({ id: schema.suppliers.id, name: schema.suppliers.name })
      .from(schema.suppliers)
      .where(and(eq(schema.suppliers.brandId, brandId), inArray(schema.suppliers.id, ids.filter((x) => UUID.test(x)))));
    if (found.length !== ids.length) throw new InvalidStateError("A supplier on this product wasn't found. Pick one from the brand's suppliers.");
    const banned = await bannedSupplierNames(tx, brandId);
    const hit = found.find((f) => banned.has(f.name.toLowerCase()));
    if (hit) throw new InvalidStateError(`${hit.name} is on the banned supplier list (rule: ${banned.get(hit.name.toLowerCase())})`);
  }
  const skus = n.variants.map((v) => v.sku).filter((s): s is string => !!s);
  if (!skus.length) return;
  const clash = await tx
    .select({ sku: schema.productVariants.sku, productId: schema.productVariants.productId })
    .from(schema.productVariants)
    .where(and(eq(schema.productVariants.brandId, brandId), inArray(schema.productVariants.sku, skus)));
  const other = clash.find((c) => c.productId !== exceptId);
  if (other) throw new InvalidStateError(`SKU ${other.sku} already belongs to another product`);
}

async function writeVariants(tx: Tx, brandId: string, productId: string, n: Normalized) {
  await tx.delete(schema.productVariants).where(eq(schema.productVariants.productId, productId));
  const rows = await tx
    .insert(schema.productVariants)
    .values(
      n.variants.map((v) => {
        const row: Partial<typeof v> = { ...v };
        delete row.suppliers; // stored in variant_suppliers, below
        return { ...(row as Omit<typeof v, "suppliers">), brandId, productId };
      }),
    )
    .returning({ id: schema.productVariants.id, position: schema.productVariants.position });
  const idAt = new Map(rows.map((r) => [r.position, r.id]));
  const links = n.variants.flatMap((v) =>
    v.suppliers.map((x, i) => ({ brandId, variantId: idAt.get(v.position)!, supplierId: x.supplierId, position: i + 1, supplierSku: x.supplierSku, unitCost: x.unitCost })),
  );
  if (links.length) await tx.insert(schema.variantSuppliers).values(links);
}

export async function createProduct(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId">, input: ProductInput, actionId?: string) {
  const n = normalize(input);
  await assertFree(tx, ctx.brandId, n);
  const [row] = await tx
    .insert(schema.products)
    .values({ ...n.product, brandId: ctx.brandId, createdBy: ctx.principalId })
    .returning({ id: schema.products.id });
  await writeVariants(tx, ctx.brandId, row.id, n);
  await tx.insert(schema.productVersions).values({
    brandId: ctx.brandId,
    productId: row.id,
    version: 1,
    snapshot: snapshotOf(n),
    authorId: ctx.principalId,
    actionId: actionId ?? null,
  });
  return { productId: row.id, version: 1, title: n.product.title, handle: n.product.handle };
}

/**
 * Replaces a product with a new full description of it (Shopify-style: the variants sent are the variants kept).
 * A viewer who can't see costs keeps the existing costs of variants they leave unchanged, matched by SKU, then by
 * option values, so editing a price never wipes a cost they couldn't see.
 */
export async function updateProduct(
  tx: Tx,
  ctx: Pick<Ctx, "brandId" | "principalId" | "role">,
  productId: string,
  input: ProductInput & { baseVersion?: number },
  actionId?: string,
) {
  const cur = await getProduct(tx, { brandId: ctx.brandId, role: "owner" }, productId);
  if (input.baseVersion !== undefined && input.baseVersion !== cur.version) {
    throw new InvalidStateError(`"${cur.title}" changed since version ${input.baseVersion} (now version ${cur.version}). Read it again and redo the edit.`);
  }
  // Left out means unchanged: renaming keeps the handle (as in Shopify), and a synced product keeps its link.
  const n = normalize({
    ...keepOmittedSuppliers(input, cur),
    handle: input.handle ?? cur.handle,
    source: input.source ?? cur.source,
    externalId: input.externalId === undefined ? cur.externalId : input.externalId,
  });
  keepHiddenCosts(n, cur, ctx.role);
  const before = JSON.stringify(snapshotOf(normalize(toInput(cur))));
  if (JSON.stringify(snapshotOf(n)) === before) return { productId, version: cur.version, title: cur.title, changed: false };

  await assertFree(tx, ctx.brandId, n, productId);
  const version = cur.version + 1;
  await tx.update(schema.products).set({ ...n.product, version, updatedAt: new Date() }).where(eq(schema.products.id, productId));
  await writeVariants(tx, ctx.brandId, productId, n);
  await tx.insert(schema.productVersions).values({
    brandId: ctx.brandId,
    productId,
    version,
    snapshot: snapshotOf(n),
    authorId: ctx.principalId,
    actionId: actionId ?? null,
  });
  return { productId, version, title: n.product.title, changed: true };
}

export async function deleteProduct(tx: Tx, ctx: Pick<Ctx, "brandId">, productId: string) {
  const [p] = await tx.select({ title: schema.products.title }).from(schema.products).where(and(eq(schema.products.brandId, ctx.brandId), eq(schema.products.id, productId)));
  if (!p) throw new NotFoundError("Product not found");
  await tx.delete(schema.products).where(eq(schema.products.id, productId));
  return { productId, title: p.title };
}

/** A product as an input again: what the editor starts from and what an update is compared against. */
export function toInput(p: Product): ProductInput {
  return {
    title: p.title,
    handle: p.handle,
    description: p.description,
    vendor: p.vendor,
    productType: p.productType,
    tags: p.tags,
    status: p.status,
    options: p.options,
    currency: p.currency,
    source: p.source,
    externalId: p.externalId,
    variants: p.variants.map((v) => ({
      options: v.options,
      sku: v.sku,
      barcode: v.barcode,
      price: v.price,
      compareAtPrice: v.compareAtPrice,
      cost: v.cost,
      inventoryQuantity: v.inventoryQuantity,
      weight: v.weight,
      weightUnit: v.weightUnit,
      suppliers: v.suppliers.map((x) => ({ supplierId: x.supplierId, supplierSku: x.supplierSku, unitCost: x.unitCost })),
    })),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One product by id or handle. */
export async function getProduct(tx: Tx, ctx: Pick<Ctx, "brandId" | "role">, idOrHandle: string): Promise<Product> {
  const key = idOrHandle.trim();
  const [p] = await tx
    .select()
    .from(schema.products)
    .where(and(eq(schema.products.brandId, ctx.brandId), UUID.test(key) ? eq(schema.products.id, key) : eq(schema.products.handle, key.toLowerCase())));
  if (!p) throw new NotFoundError("Product not found");
  const vs = await tx.select().from(schema.productVariants).where(eq(schema.productVariants.productId, p.id));
  const links = roleCan(ctx.role, "view_restricted") ? await linksOf(tx, vs.map((v) => v.id)) : [];
  return shape(p, vs, ctx.role, links);
}

export interface FindProducts {
  /** Words to find in a title, handle, type, vendor, tag or SKU. */
  query?: string;
  /** An exact SKU: returns the one product that has it. */
  sku?: string;
  status?: ProductStatus | "any";
  limit?: number;
  offset?: number;
}

/**
 * Exact lookup, not ranked search: every word given must appear (in the title, handle, type, vendor, a tag or a
 * SKU), so it never returns a "close enough" product. Active products only unless status says otherwise.
 */
export async function findProducts(tx: Tx, ctx: Pick<Ctx, "brandId" | "role">, f: FindProducts = {}) {
  const P = schema.products;
  const V = schema.productVariants;
  const where: SQL[] = [eq(P.brandId, ctx.brandId)];
  const status = f.status ?? "active";
  if (status !== "any") where.push(eq(P.status, status));
  if (f.sku?.trim()) {
    where.push(sql`exists (select 1 from ${V} where ${V.productId} = ${P.id} and lower(${V.sku}) = ${f.sku.trim().toLowerCase()})`);
  }
  const words = (f.query ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0, 12) ?? [];
  for (const w of words) {
    const like = `%${w}%`;
    where.push(
      or(
        ilike(P.title, like),
        ilike(P.handle, like),
        ilike(P.productType, like),
        ilike(P.vendor, like),
        sql`exists (select 1 from unnest(${P.tags}) t where t ilike ${like})`,
        sql`exists (select 1 from ${V} where ${V.productId} = ${P.id} and (${V.sku} ilike ${like} or ${V.title} ilike ${like}))`,
      )!,
    );
  }
  const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(P).where(and(...where));
  const rows = await tx
    .select()
    .from(P)
    .where(and(...where))
    .orderBy(asc(P.title), desc(P.updatedAt))
    .limit(Math.min(f.limit ?? 20, 100))
    .offset(f.offset ?? 0);
  const vs = rows.length ? await tx.select().from(V).where(inArray(V.productId, rows.map((r) => r.id))) : [];
  const links = roleCan(ctx.role, "view_restricted") ? await linksOf(tx, vs.map((v) => v.id)) : [];
  return { total, products: rows.map((r) => shape(r, vs.filter((v) => v.productId === r.id), ctx.role, links)) };
}

/** Version history of a product, newest first, with who made each. */
export async function productVersions(tx: Tx, productId: string) {
  return tx
    .select({
      version: schema.productVersions.version,
      createdAt: schema.productVersions.createdAt,
      authorName: sql<string | null>`coalesce(${schema.users.name}, ${schema.users.email})`,
    })
    .from(schema.productVersions)
    .leftJoin(schema.users, eq(schema.users.id, schema.productVersions.authorId))
    .where(eq(schema.productVersions.productId, productId))
    .orderBy(desc(schema.productVersions.version));
}

/** Lowest and highest price, for one line in a list or an approval card ("$18.00–$34.00"). */
export function priceRange(p: Pick<Product, "currency" | "variants">) {
  const prices = p.variants.map((v) => Number(v.price));
  const fmt = (x: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: p.currency }).format(x);
  const lo = Math.min(...prices);
  const hi = Math.max(...prices);
  return lo === hi ? fmt(lo) : `${fmt(lo)}–${fmt(hi)}`;
}
