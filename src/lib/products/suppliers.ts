import "server-only";
import { and, asc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { ForbiddenError, InvalidStateError, NotFoundError } from "@/lib/core";
import { roleCan } from "@/lib/identity";

/**
 * The brand's suppliers, and which product variants each supplies (variant_suppliers, written with the product:
 * see products/store.ts). Supplier details are procurement data, so only roles that see restricted knowledge
 * (owner, admin) read them; anyone may propose a change, which the owner approves, like everything in the brain.
 * The brand's "banned supplier" hard rules apply by name: a banned supplier can't be added, renamed into, or linked.
 */

export interface SupplierInput {
  name: string;
  contact?: string | null;
  website?: string | null;
  location?: string | null;
  leadTimeDays?: number | null;
  minOrderQuantity?: number | null;
  currency?: string;
  notes?: string;
}

export interface Supplier {
  id: string;
  name: string;
  contact: string | null;
  website: string | null;
  location: string | null;
  leadTimeDays: number | null;
  minOrderQuantity: number | null;
  currency: string;
  notes: string;
  version: number;
  updatedAt: Date;
  /** How many product variants it supplies. */
  variantCount: number;
}

export interface SuppliedVariant {
  productId: string;
  productTitle: string;
  variantTitle: string;
  sku: string | null;
  supplierSku: string | null;
  unitCost: string | null;
  /** True when this supplier is the variant's main (first) one. */
  main: boolean;
}

export type SupplierDetail = Supplier & { supplies: SuppliedVariant[] };

const clean = (s: string | null | undefined) => (s ?? "").trim();
const orNull = (s: string | null | undefined) => clean(s) || null;

/** Supplier details are for the owner and admins. */
export function assertSeesSuppliers(ctx: Pick<Ctx, "role">) {
  if (!roleCan(ctx.role, "view_restricted")) throw new ForbiddenError("Supplier details are only shown to the owner and admins.");
}

function wholeOrNull(label: string, v: number | null | undefined, max: number) {
  if (v === null || v === undefined) return null;
  if (!Number.isInteger(v) || v < 0 || v > max) throw new InvalidStateError(`${label} must be a whole number from 0 to ${max}`);
  return v;
}

export function normalizeSupplier(input: SupplierInput) {
  const name = clean(input.name);
  if (!name) throw new InvalidStateError("A supplier needs a name");
  const currency = clean(input.currency || "USD").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new InvalidStateError(`Currency "${currency}" isn't a three-letter code like USD`);
  const website = orNull(input.website);
  if (website && !/^https?:\/\/\S+$/i.test(website)) throw new InvalidStateError(`Website "${website}" should start with http:// or https://`);
  return {
    name,
    contact: orNull(input.contact),
    website,
    location: orNull(input.location),
    leadTimeDays: wholeOrNull("Lead time", input.leadTimeDays, 3650),
    minOrderQuantity: wholeOrNull("Minimum order", input.minOrderQuantity, 1_000_000_000),
    currency,
    notes: clean(input.notes),
  };
}

/** Names on the brand's active "banned supplier" rules, lowercased. */
export async function bannedSupplierNames(tx: Tx, brandId: string) {
  const rows = await tx
    .select({ text: schema.beliefs.text, check: schema.beliefs.check })
    .from(schema.beliefs)
    .where(and(eq(schema.beliefs.brandId, brandId), eq(schema.beliefs.kind, "rule"), eq(schema.beliefs.active, true)));
  const out = new Map<string, string>();
  for (const r of rows) {
    const c = r.check as { type?: string; names?: unknown } | null;
    if (c?.type !== "banned_supplier" || !Array.isArray(c.names)) continue;
    for (const n of c.names) if (typeof n === "string" && n.trim()) out.set(n.trim().toLowerCase(), r.text);
  }
  return out;
}

async function assertNotBanned(tx: Tx, brandId: string, name: string) {
  const rule = (await bannedSupplierNames(tx, brandId)).get(name.trim().toLowerCase());
  if (rule) throw new InvalidStateError(`${name} is on the banned supplier list (rule: ${rule})`);
}

async function assertNameFree(tx: Tx, brandId: string, name: string, exceptId?: string) {
  const [taken] = await tx
    .select({ id: schema.suppliers.id, name: schema.suppliers.name })
    .from(schema.suppliers)
    .where(and(eq(schema.suppliers.brandId, brandId), sql`lower(${schema.suppliers.name}) = ${name.toLowerCase()}`));
  if (taken && taken.id !== exceptId) throw new InvalidStateError(`There's already a supplier called "${taken.name}"`);
}

export async function createSupplier(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId">, input: SupplierInput) {
  const n = normalizeSupplier(input);
  await assertNotBanned(tx, ctx.brandId, n.name);
  await assertNameFree(tx, ctx.brandId, n.name);
  const [row] = await tx
    .insert(schema.suppliers)
    .values({ ...n, brandId: ctx.brandId, createdBy: ctx.principalId })
    .returning({ id: schema.suppliers.id });
  return { supplierId: row.id, name: n.name, version: 1 };
}

/** Replaces a supplier's details with the ones sent (all of them). baseVersion guards against overwriting newer edits. */
export async function updateSupplier(tx: Tx, ctx: Pick<Ctx, "brandId">, supplierId: string, input: SupplierInput & { baseVersion?: number }) {
  const cur = await supplierRow(tx, ctx.brandId, supplierId);
  if (input.baseVersion !== undefined && input.baseVersion !== cur.version) {
    throw new InvalidStateError(`"${cur.name}" changed since version ${input.baseVersion} (now version ${cur.version}). Read it again and redo the edit.`);
  }
  const n = normalizeSupplier(input);
  const before = normalizeSupplier({ ...cur, notes: cur.notes });
  if (JSON.stringify(n) === JSON.stringify(before)) return { supplierId, name: cur.name, version: cur.version, changed: false };
  if (n.name.toLowerCase() !== cur.name.toLowerCase()) {
    await assertNotBanned(tx, ctx.brandId, n.name);
    await assertNameFree(tx, ctx.brandId, n.name, supplierId);
  }
  const version = cur.version + 1;
  await tx.update(schema.suppliers).set({ ...n, version, updatedAt: new Date() }).where(eq(schema.suppliers.id, supplierId));
  return { supplierId, name: n.name, version, changed: true };
}

/** Deletes the supplier and its links to product variants (the products themselves stay). */
export async function deleteSupplier(tx: Tx, ctx: Pick<Ctx, "brandId">, supplierId: string) {
  const cur = await supplierRow(tx, ctx.brandId, supplierId);
  const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(schema.variantSuppliers).where(eq(schema.variantSuppliers.supplierId, supplierId));
  await tx.delete(schema.suppliers).where(eq(schema.suppliers.id, supplierId));
  return { supplierId, name: cur.name, unlinkedVariants: n };
}

async function supplierRow(tx: Tx, brandId: string, idOrName: string) {
  const key = idOrName.trim();
  const byId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key);
  const [row] = await tx
    .select()
    .from(schema.suppliers)
    .where(and(eq(schema.suppliers.brandId, brandId), byId ? eq(schema.suppliers.id, key) : sql`lower(${schema.suppliers.name}) = ${key.toLowerCase()}`));
  if (!row) throw new NotFoundError("Supplier not found");
  return row;
}

const counted = {
  id: schema.suppliers.id,
  name: schema.suppliers.name,
  contact: schema.suppliers.contact,
  website: schema.suppliers.website,
  location: schema.suppliers.location,
  leadTimeDays: schema.suppliers.leadTimeDays,
  minOrderQuantity: schema.suppliers.minOrderQuantity,
  currency: schema.suppliers.currency,
  notes: schema.suppliers.notes,
  version: schema.suppliers.version,
  updatedAt: schema.suppliers.updatedAt,
  // Spelled out: drizzle would render the outer id unqualified, which inside the subquery means vs.id.
  variantCount: sql<number>`(select count(*)::int from variant_suppliers vs where vs.supplier_id = "suppliers"."id")`,
};

/** A supplier by id or name, with every variant it supplies. Owner and admins only. */
export async function getSupplier(tx: Tx, ctx: Pick<Ctx, "brandId" | "role">, idOrName: string): Promise<SupplierDetail> {
  assertSeesSuppliers(ctx);
  const row = await supplierRow(tx, ctx.brandId, idOrName);
  const [s] = await tx.select(counted).from(schema.suppliers).where(eq(schema.suppliers.id, row.id));
  const V = schema.productVariants;
  const L = schema.variantSuppliers;
  const P = schema.products;
  const supplies = await tx
    .select({
      productId: P.id,
      productTitle: P.title,
      variantTitle: V.title,
      sku: V.sku,
      supplierSku: L.supplierSku,
      unitCost: L.unitCost,
      main: sql<boolean>`${L.position} = 1`,
    })
    .from(L)
    .innerJoin(V, eq(V.id, L.variantId))
    .innerJoin(P, eq(P.id, V.productId))
    .where(eq(L.supplierId, row.id))
    .orderBy(asc(P.title), asc(V.position));
  return { ...s, supplies };
}

/** The brand's suppliers, by name. Every word of `query` must appear in the name, location, contact or notes. */
export async function listSuppliers(tx: Tx, ctx: Pick<Ctx, "brandId" | "role">, opts: { query?: string; limit?: number } = {}) {
  assertSeesSuppliers(ctx);
  const S = schema.suppliers;
  const where: SQL[] = [eq(S.brandId, ctx.brandId)];
  for (const w of (opts.query ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0, 12) ?? []) {
    const like = `%${w}%`;
    where.push(or(ilike(S.name, like), ilike(S.location, like), ilike(S.contact, like), ilike(S.notes, like))!);
  }
  const rows = await tx
    .select(counted)
    .from(S)
    .where(and(...where))
    .orderBy(asc(S.name))
    .limit(Math.min(opts.limit ?? 100, 200));
  return rows as Supplier[];
}

/** id → name for the brand's suppliers, for approval cards and the product editor. */
export async function supplierNames(tx: Tx, brandId: string) {
  const rows = await tx.select({ id: schema.suppliers.id, name: schema.suppliers.name }).from(schema.suppliers).where(eq(schema.suppliers.brandId, brandId)).orderBy(asc(schema.suppliers.name));
  return rows;
}
