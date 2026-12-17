import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, MemberRole, ToolOutcome } from "@/lib/contracts";
import { agentCtx, personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { handleOf, normalize } from "@/lib/products/store";
import { approvalsView } from "@/lib/surfaces/web";
import { approvals, runner } from "@/lib/system";

/**
 * M2 product records, Shopify-shaped: products with options and variants, exact lookup by words or SKU, versions,
 * costs only for owners and admins, and the same owner-only rule as every change to the brand's brain.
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
type P = { id: string; title: string; handle: string; version: number; variants: { title: string; sku: string | null; price: string; cost: string | null; inventoryQuantity: number | null }[] };
type Found = { total: number; products: P[]; guidance: string };
const find = async (input: Record<string, unknown>, ctx: Ctx = owner) => done<Found>(await run("find_products", input, ctx));

const candle = {
  title: "Oak & Ember Candle",
  productType: "Candle",
  vendor: "Rootwell",
  tags: ["winter", "bestseller"],
  options: ["Size"],
  variants: [
    { options: ["8 oz"], sku: "OAK-8", price: "34", cost: "9.80", inventoryQuantity: 120 },
    { options: ["14 oz"], sku: "OAK-14", price: "48.00", cost: "13.10", inventoryQuantity: 40 },
  ],
};

async function newMember(role: MemberRole) {
  const [u] = await db.insert(schema.users).values({ email: `p-${role}-${randomUUID()}@test.dev` }).returning();
  await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: u.id, role }));
  return u.id;
}

beforeAll(async () => {
  const [u] = await db.insert(schema.users).values({ email: `p-owner-${randomUUID()}@test.dev` }).returning();
  ownerId = u.id;
  brandId = (await createBrand(ownerId, { name: "Products Co" })).id;
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  member = personCtx({ brandId, userId: await newMember("member"), role: "member", surface: "web" });
  admin = personCtx({ brandId, userId: await newMember("admin"), role: "admin", surface: "web" });
});

afterAll(async () => {
  await sql.end();
});

describe("checking a product the way Shopify would", () => {
  it("makes handles, variant titles and two-decimal prices", () => {
    expect(handleOf("Oak & Ember Candle")).toBe("oak-ember-candle");
    expect(handleOf("Crème brûlée — Large")).toBe("creme-brulee-large");
    const n = normalize(candle);
    expect(n.product.handle).toBe("oak-ember-candle");
    expect(n.variants.map((v) => [v.title, v.price, v.position])).toEqual([["8 oz", "34.00", 1], ["14 oz", "48.00", 2]]);
    expect(normalize({ title: "Gift card", variants: [{ price: "25" }] }).variants[0].title).toBe("Default");
  });

  it("refuses what Shopify refuses, saying why", () => {
    const bad = (p: Record<string, unknown>) => () => normalize({ ...candle, ...p });
    expect(bad({ title: " " })).toThrow(/needs a title/);
    expect(bad({ variants: [] })).toThrow(/at least one variant/);
    expect(bad({ options: ["A", "B", "C", "D"] })).toThrow(/at most three options/);
    expect(bad({ options: ["Size", "size"] })).toThrow(/must be different/);
    expect(bad({ variants: [{ options: [], price: "1" }] })).toThrow(/value for each option/);
    expect(bad({ variants: [{ options: ["8 oz"], price: "1" }, { options: ["8 OZ"], price: "2" }] })).toThrow(/both "8 OZ"/);
    expect(bad({ variants: [{ options: ["a"], sku: "X", price: "1" }, { options: ["b"], sku: "X", price: "2" }] })).toThrow(/SKU X is used by two/);
    expect(bad({ variants: [{ options: ["8 oz"], price: "34.999" }] })).toThrow(/isn't an amount/);
    expect(bad({ variants: [{ options: ["8 oz"], price: "" }] })).toThrow(/price is required/);
    expect(bad({ currency: "dollars" })).toThrow(/three-letter code/);
  });
});

describe("the owner, on the web", () => {
  let id: string;

  it("adds a product with variants straight away, and finds it by words or by exact SKU", async () => {
    const out = done<{ productId: string; handle: string; version: number }>(await run("create_product", candle, owner));
    id = out.productId;
    expect(out).toMatchObject({ handle: "oak-ember-candle", version: 1 });
    const byWords = await find({ query: "oak candle" });
    expect(byWords.products.map((p) => p.title)).toEqual(["Oak & Ember Candle"]);
    expect(byWords.guidance).toMatch(/Quote prices, SKUs and stock exactly/);
    expect((await find({ sku: "oak-14" })).products[0].variants.find((v) => v.sku === "OAK-14")).toMatchObject({ price: "48.00", inventoryQuantity: 40 });
    expect((await find({ query: "bestseller" })).total).toBe(1);
  });

  it("never returns a close-enough product: every word must match, and an empty result says not to guess", async () => {
    const none = await find({ query: "oak diffuser" });
    expect(none.products).toEqual([]);
    expect(none.guidance).toMatch(/Don't make up a product/);
  });

  it("reads by id or handle", async () => {
    const byHandle = done<P>(await run("get_product", { product: "oak-ember-candle" }, owner));
    expect(byHandle.id).toBe(id);
    expect(done<P>(await run("get_product", { product: id }, owner)).title).toBe("Oak & Ember Candle");
    expect(await run("get_product", { product: "no-such-thing" }, owner)).toMatchObject({ status: "failed" });
  });

  it("replaces it with a new version, keeping the handle when the title changes", async () => {
    const next = { ...candle, title: "Oak & Ember Soy Candle", variants: [...candle.variants, { options: ["3 oz"], sku: "OAK-3", price: "18", inventoryQuantity: 0 }] };
    const out = done<{ version: number; changed: boolean }>(await run("update_product", { ...next, productId: id, baseVersion: 1 }, owner));
    expect(out).toMatchObject({ version: 2, changed: true });
    const p = done<P>(await run("get_product", { product: id }, owner));
    expect(p).toMatchObject({ title: "Oak & Ember Soy Candle", handle: "oak-ember-candle", version: 2 });
    expect(p.variants.map((v) => v.title)).toEqual(["8 oz", "14 oz", "3 oz"]);
    const same = done<{ changed: boolean; version: number }>(await run("update_product", { ...next, productId: id, baseVersion: 2 }, owner));
    expect(same).toMatchObject({ changed: false, version: 2 });
  });

  it("refuses a stale edit, and a SKU or handle another product already has", async () => {
    const stale = await run("update_product", { ...candle, productId: id, baseVersion: 1 }, owner);
    expect(stale).toMatchObject({ status: "failed" });
    if (stale.status === "failed") expect(stale.error).toMatch(/changed since version 1/);
    const dupSku = await run("create_product", { title: "Pine Candle", variants: [{ sku: "OAK-8", price: "30" }] }, owner);
    if (dupSku.status !== "failed") throw new Error(JSON.stringify(dupSku));
    expect(dupSku.error).toMatch(/SKU OAK-8 already belongs/);
    const dupHandle = await run("create_product", { title: "Oak & Ember candle!", variants: [{ price: "30" }] }, owner);
    if (dupHandle.status !== "failed") throw new Error(JSON.stringify(dupHandle));
    expect(dupHandle.error).toMatch(/handle "oak-ember-candle" is already used/);
  });

  it("hides drafts and archived products unless asked, and deletes for good", async () => {
    const draft = done<{ productId: string }>(await run("create_product", { title: "Spring Mist", status: "draft", variants: [{ price: "30" }] }, owner)).productId;
    expect((await find({ query: "spring" })).total).toBe(0);
    expect((await find({ query: "spring", status: "any" })).total).toBe(1);
    done(await run("delete_product", { productId: draft }, owner));
    expect((await find({ query: "spring", status: "any" })).total).toBe(0);
  });
});

describe("costs", () => {
  it("are shown to owners and admins only", async () => {
    const forOwner = (await find({ sku: "OAK-8" }, owner)).products[0].variants.find((v) => v.sku === "OAK-8");
    const forAdmin = (await find({ sku: "OAK-8" }, admin)).products[0].variants.find((v) => v.sku === "OAK-8");
    const forMember = (await find({ sku: "OAK-8" }, member)).products[0].variants.find((v) => v.sku === "OAK-8");
    expect(forOwner?.cost).toBe("9.80");
    expect(forAdmin?.cost).toBe("9.80");
    expect(forMember?.cost).toBeNull();
    expect(forMember?.price).toBe("34.00");
  });

  it("aren't wiped when someone who can't see them edits the product", async () => {
    const p = (await find({ sku: "OAK-8" }, member)).products[0];
    const edit = {
      productId: p.id,
      baseVersion: p.version,
      title: p.title,
      options: ["Size"],
      productType: "Candle",
      vendor: "Rootwell",
      tags: ["winter", "bestseller"],
      variants: p.variants.map((v) => ({ options: [v.title], sku: v.sku, price: v.sku === "OAK-8" ? "36.00" : v.price, cost: null, inventoryQuantity: v.inventoryQuantity })),
    };
    const out = await run("update_product", edit, member);
    if (out.status !== "pending_approval") throw new Error(JSON.stringify(out));
    // The member's card shows the price change but not the cost.
    const memberCard = (await approvalsView(member)).items.find((i) => i.approvalId === out.approvalId)?.product;
    expect(memberCard).toMatchObject({ kind: "update" });
    if (memberCard?.kind !== "update") throw new Error("no card");
    expect(memberCard.changes).toEqual([{ label: "8 oz: price", from: "34.00", to: "36.00" }]);
    // The owner sees costs, and is shown that they stay: the card applies the same rule as the edit.
    const ownerCard = (await approvalsView(owner)).items.find((i) => i.approvalId === out.approvalId)?.product;
    if (ownerCard?.kind !== "update") throw new Error("no card");
    expect(ownerCard.changes).toEqual([{ label: "8 oz: price", from: "34.00", to: "36.00" }]);
    await approvals.decide(out.approvalId, "approved", owner);
    const after = (await find({ sku: "OAK-8" }, owner)).products[0].variants.find((v) => v.sku === "OAK-8");
    expect(after).toMatchObject({ price: "36.00", cost: "9.80" });
  });
});

describe("everyone else asks the owner", () => {
  it("a member, the owner's own agent and an admin all send a request; nothing changes until it's approved", async () => {
    const agent = agentCtx(owner, "brand-agent");
    for (const ctx of [member, admin, agent]) {
      const out = await run("create_product", { title: `Gift Box ${ctx.principalId.slice(0, 4)}`, variants: [{ price: "58" }] }, ctx);
      expect(out.status).toBe("pending_approval");
    }
    expect((await find({ query: "gift box" })).total).toBe(0);
  });

  it("shows the owner what a new product would be, variant by variant", async () => {
    const out = await run("create_product", { title: "Cedar Candle", options: ["Size"], variants: [{ options: ["8 oz"], sku: "CED-8", price: "34", inventoryQuantity: 12 }] }, member);
    if (out.status !== "pending_approval") throw new Error(JSON.stringify(out));
    const card = (await approvalsView(owner)).items.find((i) => i.approvalId === out.approvalId)?.product;
    expect(card).toEqual({ kind: "create", title: "Cedar Candle", facts: ["options: Size"], currency: "USD", variants: [{ title: "8 oz", sku: "CED-8", price: "34.00", stock: 12 }] });
    await approvals.decide(out.approvalId, "approved", owner);
    expect((await find({ sku: "CED-8" })).products[0].title).toBe("Cedar Candle");
  });
});

describe("isolation", () => {
  it("another brand sees none of it, and may reuse the same SKU and handle", async () => {
    const [u] = await db.insert(schema.users).values({ email: `p-other-${randomUUID()}@test.dev` }).returning();
    const other = (await createBrand(u.id, { name: "Other Products" })).id;
    const outsider = personCtx({ brandId: other, userId: u.id, role: "owner", surface: "web" });
    expect((await find({ query: "oak", status: "any" }, outsider)).total).toBe(0);
    expect((await find({ sku: "OAK-8" }, outsider)).total).toBe(0);
    expect((await run("create_product", { ...candle }, outsider)).status).toBe("done");
  });
});
