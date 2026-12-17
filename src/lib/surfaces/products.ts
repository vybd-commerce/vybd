import "server-only";
import { and, eq } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import type { ApprovalItem, Ctx, MemberRole } from "@/lib/contracts";
import { NotFoundError, withBrand } from "@/lib/core";
import {
  findProducts,
  getProduct,
  keepHiddenCosts,
  keepOmittedSuppliers,
  normalize,
  priceRange,
  productVersions,
  supplierNames,
  type Product,
  type ProductInput,
} from "@/lib/products";
import { roleCan } from "@/lib/identity";

/** The Products pages' data, and what a product request would do on its approval card. */

const scope = (ctx: Ctx) => ({ brandId: ctx.brandId, userId: ctx.principalId });
/** Only the owner changes products directly on the web; everyone else sends a request (same as knowledge). */
const appliesDirectly = (ctx: Ctx) => roleCan(ctx.role, "approve_action");

export async function productsView(ctx: Ctx, q: { query?: string; status?: string }) {
  const status = q.status === "draft" || q.status === "archived" || q.status === "any" ? q.status : "active";
  return withBrand(scope(ctx), async (tx) => {
    const found = await findProducts(tx, ctx, { query: q.query, status, limit: 100 });
    return {
      ...found,
      status,
      query: q.query ?? "",
      appliesDirectly: appliesDirectly(ctx),
      seesCost: roleCan(ctx.role, "view_restricted"),
      rows: found.products.map((p) => ({
        id: p.id,
        title: p.title,
        handle: p.handle,
        status: p.status,
        productType: p.productType,
        variants: p.variants.length,
        price: priceRange(p),
        stock: p.variants.some((v) => v.inventoryQuantity !== null) ? p.variants.reduce((n, v) => n + (v.inventoryQuantity ?? 0), 0) : null,
        skus: p.variants.map((v) => v.sku).filter(Boolean) as string[],
      })),
    };
  });
}

export async function productView(ctx: Ctx, idOrHandle: string) {
  return withBrand(scope(ctx), async (tx) => {
    let product: Product;
    try {
      product = await getProduct(tx, ctx, idOrHandle);
    } catch (err) {
      if (err instanceof NotFoundError) return null;
      throw err;
    }
    const seesCost = roleCan(ctx.role, "view_restricted");
    return {
      product,
      versions: await productVersions(tx, product.id),
      appliesDirectly: appliesDirectly(ctx),
      seesCost,
      supplierChoices: seesCost ? await supplierNames(tx, ctx.brandId) : [],
    };
  });
}

/** The supplier list the product editor offers (owner and admins only; empty for everyone else). */
export async function supplierChoicesFor(ctx: Ctx) {
  if (!roleCan(ctx.role, "view_restricted")) return [];
  return withBrand(scope(ctx), (tx) => supplierNames(tx, ctx.brandId));
}

export type ProductCard =
  | { kind: "create"; title: string; facts: string[]; currency: string; variants: { title: string; sku: string | null; price: string; stock: number | null }[] }
  | { kind: "update"; title: string; baseVersion: number | null; changes: { label: string; from: string | null; to: string | null }[] }
  | { kind: "delete"; title: string; variants: number }
  | { kind: "missing" };

const PRODUCT_TOOLS = new Set(["create_product", "update_product", "delete_product"]);

function facts(p: Pick<Product, "productType" | "vendor" | "status" | "options" | "tags">) {
  return [
    p.productType,
    p.vendor && `by ${p.vendor}`,
    p.status !== "active" && p.status,
    p.options.length ? `options: ${p.options.join(", ")}` : null,
    p.tags.length ? `tags: ${p.tags.join(", ")}` : null,
  ].filter(Boolean) as string[];
}

const show = (v: string | number | null | undefined) => (v === null || v === undefined || v === "" ? null : String(v));

/** What a product request would do, for its approval card. Costs follow the viewer's role, as everywhere. */
export async function productCardOf(tx: Tx, ctx: Ctx, i: Pick<ApprovalItem, "tool" | "input" | "requestedBy">): Promise<ProductCard | null> {
  if (!PRODUCT_TOOLS.has(i.tool)) return null;
  const input = i.input as Record<string, unknown>;
  if (i.tool === "create_product") {
    let n;
    try {
      n = normalize(input as unknown as ProductInput);
    } catch {
      return { kind: "create", title: String(input.title ?? "Untitled product"), facts: ["This request isn't a valid product; approving it will fail."], currency: "USD", variants: [] };
    }
    return {
      kind: "create",
      title: n.product.title,
      facts: facts(n.product),
      currency: n.product.currency,
      variants: n.variants.map((v) => ({ title: v.title, sku: v.sku, price: v.price, stock: v.inventoryQuantity })),
    };
  }
  let cur: Product;
  try {
    cur = await getProduct(tx, ctx, String(input.productId));
  } catch (err) {
    if (err instanceof NotFoundError) return { kind: "missing" };
    throw err;
  }
  if (i.tool === "delete_product") return { kind: "delete", title: cur.title, variants: cur.variants.length };

  let n;
  let withCosts: Product;
  try {
    // Same as when the edit runs: suppliers left out stay, and costs and suppliers the requester couldn't see stay.
    withCosts = await getProduct(tx, { brandId: ctx.brandId, role: "owner" }, cur.id);
    n = normalize({ ...keepOmittedSuppliers(input as unknown as ProductInput, withCosts), handle: (input.handle as string | undefined) ?? cur.handle });
    const [m] = await tx
      .select({ role: schema.members.role })
      .from(schema.members)
      .where(and(eq(schema.members.brandId, ctx.brandId), eq(schema.members.userId, i.requestedBy)));
    keepHiddenCosts(n, withCosts, (m?.role as MemberRole | undefined) ?? "member");
  } catch (err) {
    return { kind: "update", title: cur.title, baseVersion: null, changes: [{ label: "Problem", from: null, to: `This edit isn't valid: ${(err as Error).message}` }] };
  }
  const changes: { label: string; from: string | null; to: string | null }[] = [];
  const field = (label: string, from: unknown, to: unknown) => {
    const a = show(Array.isArray(from) ? from.join(", ") : (from as string | null));
    const b = show(Array.isArray(to) ? to.join(", ") : (to as string | null));
    if (a !== b) changes.push({ label, from: a, to: b });
  };
  field("Title", cur.title, n.product.title);
  field("Handle", cur.handle, n.product.handle);
  field("Description", cur.description, n.product.description);
  field("Type", cur.productType, n.product.productType);
  field("Vendor", cur.vendor, n.product.vendor);
  field("Status", cur.status, n.product.status);
  field("Tags", cur.tags, n.product.tags);
  field("Options", cur.options, n.product.options);
  field("Currency", cur.currency, n.product.currency);
  const seesCost = roleCan(ctx.role, "view_restricted");
  const supplierName = new Map((seesCost ? await supplierNames(tx, ctx.brandId) : []).map((s) => [s.id, s.name]));
  const suppliersText = (list: { supplierId: string; supplierSku: string | null; unitCost: string | null }[]) =>
    list
      .map((x) => {
        const extra = [x.supplierSku, x.unitCost].filter(Boolean).join(", ");
        return `${supplierName.get(x.supplierId) ?? "a supplier that no longer exists"}${extra ? ` (${extra})` : ""}`;
      })
      .join("; ");
  const withSuppliers = new Map(withCosts.variants.map((v) => [v.title.toLowerCase(), v]));
  const before = new Map(cur.variants.map((v) => [v.title.toLowerCase(), v]));
  for (const v of n.variants) {
    const was = before.get(v.title.toLowerCase());
    before.delete(v.title.toLowerCase());
    if (!was) {
      changes.push({ label: `New variant ${v.title}`, from: null, to: [v.sku && `SKU ${v.sku}`, `${v.price} ${n.product.currency}`, v.inventoryQuantity !== null && `${v.inventoryQuantity} in stock`].filter(Boolean).join(" · ") });
      continue;
    }
    field(`${v.title}: price`, was.price, v.price);
    field(`${v.title}: compare-at price`, was.compareAtPrice, v.compareAtPrice);
    if (seesCost) field(`${v.title}: cost`, was.cost, v.cost);
    if (seesCost) field(`${v.title}: suppliers`, suppliersText(withSuppliers.get(v.title.toLowerCase())?.suppliers ?? []), suppliersText(v.suppliers));
    field(`${v.title}: SKU`, was.sku, v.sku);
    field(`${v.title}: barcode`, was.barcode, v.barcode);
    field(`${v.title}: stock`, was.inventoryQuantity, v.inventoryQuantity);
    field(`${v.title}: weight`, was.weight && `${was.weight} ${was.weightUnit}`, v.weight && `${v.weight} ${v.weightUnit}`);
  }
  for (const gone of before.values()) changes.push({ label: `Remove variant ${gone.title}`, from: [gone.sku && `SKU ${gone.sku}`, gone.price].filter(Boolean).join(" · "), to: null });
  return { kind: "update", title: cur.title, baseVersion: typeof input.baseVersion === "number" ? input.baseVersion : null, changes };
}
