import "server-only";
import type { Tx } from "@/db";
import type { ApprovalItem, Ctx } from "@/lib/contracts";
import { NotFoundError, withBrand } from "@/lib/core";
import { roleCan } from "@/lib/identity";
import { getSupplier, listSuppliers, normalizeSupplier, type SupplierDetail, type SupplierInput } from "@/lib/products";

/**
 * The Suppliers pages' data and their approval cards. Supplier details are for the owner and admins: a member gets
 * null from the views, and a card that says only that a supplier change is waiting.
 */

const scope = (ctx: Ctx) => ({ brandId: ctx.brandId, userId: ctx.principalId });
const sees = (ctx: Ctx) => roleCan(ctx.role, "view_restricted");

export async function suppliersView(ctx: Ctx, query?: string) {
  if (!sees(ctx)) return null;
  return withBrand(scope(ctx), async (tx) => ({
    query: query?.trim() ?? "",
    suppliers: await listSuppliers(tx, ctx, { query, limit: 200 }),
    appliesDirectly: roleCan(ctx.role, "approve_action"),
  }));
}

export async function supplierView(ctx: Ctx, id: string) {
  if (!sees(ctx) || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  return withBrand(scope(ctx), async (tx) => {
    try {
      return { supplier: await getSupplier(tx, ctx, id), appliesDirectly: roleCan(ctx.role, "approve_action") };
    } catch (err) {
      if (err instanceof NotFoundError) return null;
      throw err;
    }
  });
}

export type SupplierCard =
  | { kind: "create"; name: string; facts: string[] }
  | { kind: "update"; title: string; baseVersion: number | null; changes: { label: string; from: string | null; to: string | null }[] }
  | { kind: "delete"; title: string; variants: number }
  | { kind: "missing" }
  | { kind: "hidden" };

const TOOLS = new Set(["create_supplier", "update_supplier", "delete_supplier"]);

const FIELDS: [keyof ReturnType<typeof normalizeSupplier>, string, (v: unknown) => string | null][] = [
  ["name", "Name", (v) => (v ? String(v) : null)],
  ["contact", "Contact", (v) => (v ? String(v) : null)],
  ["website", "Website", (v) => (v ? String(v) : null)],
  ["location", "Ships from", (v) => (v ? String(v) : null)],
  ["leadTimeDays", "Lead time", (v) => (v === null || v === undefined ? null : `${v} days`)],
  ["minOrderQuantity", "Minimum order", (v) => (v === null || v === undefined ? null : `${Number(v).toLocaleString("en-US")} units`)],
  ["currency", "Currency", (v) => (v ? String(v) : null)],
  ["notes", "Notes", (v) => (v ? String(v) : null)],
];

/** What a supplier request would do, for its approval card. */
export async function supplierCardOf(tx: Tx, ctx: Ctx, i: Pick<ApprovalItem, "tool" | "input">): Promise<SupplierCard | null> {
  if (!TOOLS.has(i.tool)) return null;
  if (!sees(ctx)) return { kind: "hidden" };
  const input = i.input as Record<string, unknown>;
  if (i.tool === "create_supplier") {
    try {
      const n = normalizeSupplier(input as unknown as SupplierInput);
      return { kind: "create", name: n.name, facts: FIELDS.slice(1).map(([k, label, fmt]) => fmt(n[k]) && `${label}: ${fmt(n[k])}`).filter(Boolean) as string[] };
    } catch (err) {
      return { kind: "create", name: String(input.name ?? "Unnamed supplier"), facts: [`This request isn't valid: ${(err as Error).message}`] };
    }
  }
  let cur: SupplierDetail;
  try {
    cur = await getSupplier(tx, ctx, String(input.supplierId));
  } catch (err) {
    if (err instanceof NotFoundError) return { kind: "missing" };
    throw err;
  }
  if (i.tool === "delete_supplier") return { kind: "delete", title: cur.name, variants: cur.supplies.length };
  let n;
  try {
    n = normalizeSupplier(input as unknown as SupplierInput);
  } catch (err) {
    return { kind: "update", title: cur.name, baseVersion: null, changes: [{ label: "Problem", from: null, to: `This edit isn't valid: ${(err as Error).message}` }] };
  }
  const before = normalizeSupplier(cur);
  const changes = FIELDS.map(([k, label, fmt]) => ({ label, from: fmt(before[k]), to: fmt(n[k]) })).filter((c) => c.from !== c.to);
  return { kind: "update", title: cur.name, baseVersion: typeof input.baseVersion === "number" ? input.baseVersion : null, changes };
}
