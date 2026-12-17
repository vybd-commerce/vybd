import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, MemberRole, ToolOutcome } from "@/lib/contracts";
import { personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { approvalsView } from "@/lib/surfaces/web";
import { approvals, runner } from "@/lib/system";

/**
 * Suppliers: the brand's supplier records, linked to product variants with the supplier's code and unit cost.
 * Only owners and admins see them; changes follow the owner-only rule; the banned-supplier hard rule applies to
 * adding, renaming and linking.
 */

let brandId: string;
let ownerId: string;
let owner: Ctx;
let member: Ctx;
let admin: Ctx;

const run = (name: string, input: unknown, ctx: Ctx) => runner.run(name, input, ctx, { idempotencyKey: randomUUID() });
const done = <T>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};
const pending = (o: ToolOutcome) => {
  if (o.status !== "pending_approval") throw new Error(`expected pending_approval, got ${JSON.stringify(o)}`);
  return o;
};
type Link = { supplierId: string; name: string; supplierSku: string | null; unitCost: string | null; leadTimeDays: number | null };
type P = { id: string; version: number; variants: { title: string; sku: string | null; price: string; cost: string | null; suppliers: Link[] }[] };
const product = async (id: string, ctx: Ctx = owner) => done<P>(await run("get_product", { product: id }, ctx));
const addSupplier = async (input: Record<string, unknown>) => done<{ supplierId: string }>(await run("create_supplier", input, owner)).supplierId;

async function newMember(role: MemberRole) {
  const [u] = await db.insert(schema.users).values({ email: `s-${role}-${randomUUID()}@test.dev` }).returning();
  await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: u.id, role }));
  return u.id;
}

async function banRule(name: string) {
  await withBrand({ brandId, userId: ownerId }, (tx) =>
    tx.insert(schema.beliefs).values({ brandId, kind: "rule", text: `Don't buy from ${name}`, check: { type: "banned_supplier", names: [name] }, createdBy: ownerId }),
  );
}

let hearth: string;
let lumen: string;

beforeAll(async () => {
  const [u] = await db.insert(schema.users).values({ email: `s-owner-${randomUUID()}@test.dev` }).returning();
  ownerId = u.id;
  brandId = (await createBrand(ownerId, { name: "Suppliers Co" })).id;
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  member = personCtx({ brandId, userId: await newMember("member"), role: "member", surface: "web" });
  admin = personCtx({ brandId, userId: await newMember("admin"), role: "admin", surface: "web" });
  hearth = await addSupplier({ name: "Hearth Wicks", contact: "Dana, dana@hearth.test", location: "Portland, OR", leadTimeDays: 21, minOrderQuantity: 5000 });
  lumen = await addSupplier({ name: "Lumen Wax", leadTimeDays: 10, currency: "usd" });
});

afterAll(async () => {
  await sql.end();
});

describe("supplier records", () => {
  it("the owner adds suppliers directly; owners and admins find them by words", async () => {
    type Found = { suppliers: { id: string; name: string; leadTimeDays: number | null; currency: string }[] };
    const all = done<Found>(await run("find_suppliers", {}, admin)).suppliers;
    expect(all.map((s) => s.name)).toEqual(["Hearth Wicks", "Lumen Wax"]);
    expect(all[1].currency).toBe("USD");
    expect(done<Found>(await run("find_suppliers", { query: "portland" }, owner)).suppliers.map((s) => s.id)).toEqual([hearth]);
  });

  it("names are unique, whatever the case", async () => {
    expect(await run("create_supplier", { name: "hearth wicks" }, owner)).toMatchObject({ status: "failed", error: expect.stringMatching(/already a supplier called "Hearth Wicks"/) });
  });

  it("members can't read suppliers, but may suggest one for the owner to approve", async () => {
    expect(await run("find_suppliers", {}, member)).toMatchObject({ status: "failed", error: expect.stringMatching(/only shown to the owner and admins/) });
    expect(await run("get_supplier", { supplier: hearth }, member)).toMatchObject({ status: "failed" });
    const asked = pending(await run("create_supplier", { name: "Cedar Jar Co", leadTimeDays: 30, reason: "Cheaper jars" }, member));
    const ownerCard = (await approvalsView(owner)).items.find((i) => i.approvalId === asked.approvalId)?.supplier;
    expect(ownerCard).toEqual({ kind: "create", name: "Cedar Jar Co", facts: ["Lead time: 30 days", "Currency: USD"] });
    const memberCard = (await approvalsView(member)).items.find((i) => i.approvalId === asked.approvalId)?.supplier;
    if (memberCard) expect(memberCard).toEqual({ kind: "hidden" });
    await approvals.decide(asked.approvalId, "approved", owner);
    expect(done<{ name: string }>(await run("get_supplier", { supplier: "cedar jar co" }, owner)).name).toBe("Cedar Jar Co");
  });

  it("an edit replaces the details and guards the version; the card lists what changes", async () => {
    const s = done<{ version: number }>(await run("get_supplier", { supplier: lumen }, owner));
    const asked = pending(await run("update_supplier", { supplierId: lumen, baseVersion: s.version, name: "Lumen Wax", leadTimeDays: 14, notes: "Soy blend" }, admin));
    const card = (await approvalsView(owner)).items.find((i) => i.approvalId === asked.approvalId)?.supplier;
    expect(card).toMatchObject({
      kind: "update",
      changes: [
        { label: "Lead time", from: "10 days", to: "14 days" },
        { label: "Notes", from: null, to: "Soy blend" },
      ],
    });
    await approvals.decide(asked.approvalId, "approved", owner);
    const stale = await run("update_supplier", { supplierId: lumen, baseVersion: s.version, name: "Lumen Wax" }, owner);
    expect(stale).toMatchObject({ status: "failed", error: expect.stringMatching(/changed since version 1/) });
  });
});

describe("the banned-supplier rule", () => {
  it("blocks adding or renaming to a banned name, for the owner too", async () => {
    await banRule("Brightwick Co.");
    expect(await run("create_supplier", { name: "brightwick co." }, owner)).toMatchObject({ status: "blocked" });
    const s = done<{ version: number }>(await run("get_supplier", { supplier: "Cedar Jar Co" }, owner));
    expect(await run("update_supplier", { supplierId: (await idOf("Cedar Jar Co")), baseVersion: s.version, name: "Brightwick Co." }, owner)).toMatchObject({
      status: "blocked",
    });
  });

  it("refuses to link a product to a supplier banned after it was added", async () => {
    const old = await addSupplier({ name: "Oldwick Ltd" });
    await banRule("Oldwick Ltd");
    const out = await run("create_product", { title: "Banned wick candle", variants: [{ price: "30", suppliers: [{ supplierId: old }] }] }, owner);
    expect(out).toMatchObject({ status: "failed", error: expect.stringMatching(/Oldwick Ltd is on the banned supplier list/) });
  });
});

async function idOf(name: string) {
  return done<{ id: string }>(await run("get_supplier", { supplier: name }, owner)).id;
}

describe("suppliers on product variants", () => {
  let productId: string;
  // A function: the supplier ids exist only once the first beforeAll has run.
  const base = () => ({
    title: "Fir Candle",
    options: ["Size"],
    variants: [
      { options: ["8 oz"], sku: "FIR-8", price: "34", cost: "9.80", suppliers: [{ supplierId: hearth, supplierSku: "HW-C8", unitCost: "0.42" }, { supplierId: lumen }] },
      { options: ["14 oz"], sku: "FIR-14", price: "48", suppliers: [{ supplierId: hearth, supplierSku: "HW-C14", unitCost: "0.55" }] },
    ],
  });

  beforeAll(async () => {
    productId = done<{ productId: string }>(await run("create_product", base(), owner)).productId;
  });

  it("shows owners and admins who supplies each variant, main first; members see none", async () => {
    const p = await product(productId, admin);
    expect(p.variants[0].suppliers.map((s) => [s.name, s.supplierSku, s.unitCost, s.leadTimeDays])).toEqual([
      ["Hearth Wicks", "HW-C8", "0.42", 21],
      ["Lumen Wax", null, null, 14],
    ]);
    const seen = await product(productId, member);
    expect(seen.variants.map((v) => v.suppliers)).toEqual([[], []]);
    expect(seen.variants[0].cost).toBeNull();
  });

  it("a supplier lists every variant it supplies", async () => {
    type S = { supplies: { productTitle: string; variantTitle: string; supplierSku: string | null; main: boolean }[]; variantCount: number };
    const s = done<S>(await run("get_supplier", { supplier: "Hearth Wicks" }, owner));
    expect(s.variantCount).toBe(2);
    expect(s.supplies.map((v) => [v.variantTitle, v.supplierSku, v.main])).toEqual([["8 oz", "HW-C8", true], ["14 oz", "HW-C14", true]]);
    const l = done<S>(await run("get_supplier", { supplier: lumen }, owner));
    expect(l.supplies.map((v) => [v.variantTitle, v.main])).toEqual([["8 oz", false]]);
  });

  it("a member's edit can't see suppliers, so it keeps them, and the card shows only what changes", async () => {
    const p = await product(productId, member);
    const edit = {
      productId,
      baseVersion: p.version,
      ...base(),
      variants: base().variants.map((v, n) => ({ options: v.options, sku: v.sku, price: n === 0 ? "36" : v.price })),
    };
    const asked = pending(await run("update_product", edit, member));
    const card = (await approvalsView(owner)).items.find((i) => i.approvalId === asked.approvalId)?.product;
    expect(card).toMatchObject({ kind: "update", changes: [{ label: "8 oz: price", from: "34.00", to: "36.00" }] });
    await approvals.decide(asked.approvalId, "approved", owner);
    const after = await product(productId);
    expect(after.variants[0]).toMatchObject({ price: "36.00", cost: "9.80" });
    expect(after.variants[0].suppliers.map((s) => s.name)).toEqual(["Hearth Wicks", "Lumen Wax"]);
  });

  it("an edit that leaves suppliers out keeps them; an empty list removes them; the card says so", async () => {
    const p = await product(productId);
    const variants = p.variants.map((v) => ({ options: [v.title], sku: v.sku, price: v.price }));
    done(await run("update_product", { productId, baseVersion: p.version, title: "Fir Candle", options: ["Size"], variants: variants.map((v) => ({ ...v, price: "50" })) }, owner));
    const kept = await product(productId);
    expect(kept.variants.map((v) => v.suppliers.length)).toEqual([2, 1]);

    const asked = pending(
      await run("update_product", { productId, baseVersion: kept.version, title: "Fir Candle", options: ["Size"], variants: [{ ...variants[0], price: "50", suppliers: [] }, { ...variants[1], price: "50" }] }, admin),
    );
    const card = (await approvalsView(owner)).items.find((i) => i.approvalId === asked.approvalId)?.product;
    expect(card).toMatchObject({ kind: "update", changes: [{ label: "8 oz: suppliers", from: "Hearth Wicks (HW-C8, 0.42); Lumen Wax", to: null }] });
    await approvals.decide(asked.approvalId, "approved", owner);
    expect((await product(productId)).variants.map((v) => v.suppliers.length)).toEqual([0, 1]);
  });

  it("refuses a supplier from another brand, or the same supplier twice", async () => {
    const [u] = await db.insert(schema.users).values({ email: `s-other-${randomUUID()}@test.dev` }).returning();
    const other = (await createBrand(u.id, { name: "Other Suppliers Co" })).id;
    const theirs = await withBrand({ brandId: other, userId: u.id }, (tx) => tx.insert(schema.suppliers).values({ brandId: other, name: "Their wicks" }).returning());
    const cross = await run("create_product", { title: "Cross candle", variants: [{ price: "30", suppliers: [{ supplierId: theirs[0].id }] }] }, owner);
    expect(cross).toMatchObject({ status: "failed", error: expect.stringMatching(/supplier on this product wasn't found/) });
    const twice = await run("create_product", { title: "Twice candle", variants: [{ price: "30", suppliers: [{ supplierId: hearth }, { supplierId: hearth }] }] }, owner);
    expect(twice).toMatchObject({ status: "failed", error: expect.stringMatching(/same supplier is listed twice/) });
  });

  it("deleting a supplier unlinks it; the product stays", async () => {
    const asked = pending(await run("delete_supplier", { supplierId: hearth }, admin));
    const card = (await approvalsView(owner)).items.find((i) => i.approvalId === asked.approvalId)?.supplier;
    expect(card).toEqual({ kind: "delete", title: "Hearth Wicks", variants: 1 });
    await approvals.decide(asked.approvalId, "approved", owner);
    const p = await product(productId);
    expect(p.variants.map((v) => v.suppliers.length)).toEqual([0, 0]);
  });
});
