import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, MemberRole, ToolOutcome } from "@/lib/contracts";
import { personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { approvalsView, brainView } from "@/lib/surfaces/web";
import { approvals, runner } from "@/lib/system";

/**
 * M3's beliefs editor: voice, values and rules, versioned, turned off rather than deleted. Only the owner on the web
 * changes them directly; a rule's enforcement is what policy checks every change against, product prices included.
 */

let brandId: string;
let ownerId: string;
let owner: Ctx;
let member: Ctx;

const run = (name: string, input: unknown, ctx: Ctx) => runner.run(name, input, ctx, { idempotencyKey: randomUUID() });
const done = <T>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};
const pending = (o: ToolOutcome) => {
  if (o.status !== "pending_approval") throw new Error(`expected pending_approval, got ${JSON.stringify(o)}`);
  return o;
};
type B = { id: string; kind: string; text: string; enforce: unknown; enforced: string | null; active: boolean; version: number };
const list = async (includeOff = false) => done<{ beliefs: B[] }>(await run("list_beliefs", { includeOff }, member)).beliefs;
const cardFor = async (approvalId: string) => (await approvalsView(owner)).items.find((i) => i.approvalId === approvalId)?.belief;

async function newMember(role: MemberRole) {
  const [u] = await db.insert(schema.users).values({ email: `b-${role}-${randomUUID()}@test.dev` }).returning();
  await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: u.id, role }));
  return u.id;
}

let floorId: string;
let productId: string;

beforeAll(async () => {
  const [u] = await db.insert(schema.users).values({ email: `b-owner-${randomUUID()}@test.dev` }).returning();
  ownerId = u.id;
  brandId = (await createBrand(ownerId, { name: "Beliefs Co" })).id;
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  member = personCtx({ brandId, userId: await newMember("member"), role: "member", surface: "web" });
  // A product priced under the floor that's about to be added, made before the rule exists.
  productId = done<{ productId: string }>(
    await run("create_product", { title: "Tea light set", options: ["Size"], variants: [{ options: ["Small"], price: "18" }, { options: ["Large"], price: "36" }] }, owner),
  ).productId;
});

afterAll(async () => {
  await sql.end();
});

describe("editing beliefs", () => {
  it("the owner adds beliefs directly; everyone reads them, enforcement in words", async () => {
    done(await run("add_belief", { kind: "voice", text: "  Warm,   plain, no hype " }, owner));
    floorId = done<{ beliefId: string }>(await run("add_belief", { kind: "rule", text: "Never sell under $30", enforce: { type: "price_floor", minPrice: "$30" } }, owner)).beliefId;
    const all = await list();
    expect(all.map((b) => [b.kind, b.text, b.enforced])).toEqual([
      ["voice", "Warm, plain, no hype", null],
      ["rule", "Never sell under $30", "Blocks any price under 30.00"],
    ]);
    expect(all[1].enforce).toEqual({ type: "price_floor", minPrice: "30.00" });
  });

  it("refuses duplicates, enforced voices and empty floors, saying why", async () => {
    expect(await run("add_belief", { kind: "voice", text: "warm, plain, no hype" }, owner)).toMatchObject({ status: "failed", error: expect.stringMatching(/already has this voice/) });
    expect(await run("add_belief", { kind: "voice", text: "Short", enforce: { type: "price_floor", minPrice: "5" } }, owner)).toMatchObject({ status: "failed", error: expect.stringMatching(/Only rules can be enforced/) });
    expect(await run("add_belief", { kind: "rule", text: "Never free", enforce: { type: "price_floor", minPrice: "0" } }, owner)).toMatchObject({ status: "failed", error: expect.stringMatching(/above zero/) });
  });

  it("a member's suggestion waits for the owner, with a card", async () => {
    const asked = pending(await run("add_belief", { kind: "value", text: "Only plant wax", reason: "From the founder's story" }, member));
    expect(await cardFor(asked.approvalId)).toEqual({ kind: "add", beliefKind: "value", text: "Only plant wax", enforced: null, effects: [] });
    expect((await list()).some((b) => b.text === "Only plant wax")).toBe(false);
    await approvals.decide(asked.approvalId, "approved", owner);
    expect((await list()).some((b) => b.text === "Only plant wax")).toBe(true);
  });

  it("an edit keeps a version history and guards against stale edits", async () => {
    const voice = (await list()).find((b) => b.kind === "voice")!;
    done(await run("update_belief", { beliefId: voice.id, baseVersion: 1, text: "Warm, plain, a little wry" }, owner));
    expect(await run("update_belief", { beliefId: voice.id, baseVersion: 1, text: "Loud" }, owner)).toMatchObject({ status: "failed", error: expect.stringMatching(/changed since version 1/) });
    expect(done<{ changed: boolean }>(await run("update_belief", { beliefId: voice.id, baseVersion: 2, text: "Warm, plain, a little wry" }, owner)).changed).toBe(false);
    type G = { versions: { version: number; text: string }[] };
    expect(done<G>(await run("get_belief", { beliefId: voice.id }, member)).versions.map((v) => [v.version, v.text])).toEqual([
      [2, "Warm, plain, a little wry"],
      [1, "Warm, plain, no hype"],
    ]);
  });
});

describe("enforced rules", () => {
  it("the price floor checks every product variant, for the owner too", async () => {
    const out = await run("create_product", { title: "Cheap candle", variants: [{ options: [], sku: "CHEAP-1", price: "12" }] }, owner);
    expect(out).toMatchObject({ status: "blocked", reasons: [expect.stringMatching(/Variant CHEAP-1 is priced 12.00, under the floor of 30.00/), "Brand rule: Never sell under $30"] });
    done(await run("create_product", { title: "Fair candle", variants: [{ price: "30" }] }, owner));
  });

  it("a product already under the floor can't be saved until it's fixed; the brain home says so", async () => {
    const p = done<{ version: number }>(await run("get_product", { product: productId }, owner));
    const edit = { productId, baseVersion: p.version, title: "Tea lights", options: ["Size"], variants: [{ options: ["Small"], price: "18" }, { options: ["Large"], price: "36" }] };
    expect(await run("update_product", edit, owner)).toMatchObject({ status: "blocked", reasons: [expect.stringMatching(/^The Small variant is priced 18.00/), "Brand rule: Never sell under $30"] });
    const home = await brainView(owner);
    expect(home.checks).toContainEqual(expect.objectContaining({ ok: false, label: "1 product variant breaks a brand rule", href: `/brands/${brandId}/products/${productId}` }));
    edit.variants[0].price = "30";
    done(await run("update_product", edit, owner));
  });

  it("a member's tighter floor shows the owner which products it would catch", async () => {
    const asked = pending(await run("update_belief", { beliefId: floorId, baseVersion: 1, text: "Never sell under $35", enforce: { type: "price_floor", minPrice: "35" } }, member));
    expect(await cardFor(asked.approvalId)).toMatchObject({
      kind: "update",
      changes: [
        { label: "Words", from: "Never sell under $30", to: "Never sell under $35" },
        { label: "Enforced", from: "Blocks any price under 30.00", to: "Blocks any price under 35.00" },
      ],
      effects: [expect.stringMatching(/^Fair candle is priced 30.00/), expect.stringMatching(/^Tea lights \(Small\) is priced 30.00/)],
    });
    await approvals.decide(asked.approvalId, "rejected", owner);
  });

  it("turning an enforced rule off is flagged as less protection, and stops it being enforced", async () => {
    const asked = pending(await run("update_belief", { beliefId: floorId, baseVersion: 1, active: false }, member));
    expect(await cardFor(asked.approvalId)).toMatchObject({
      changes: [{ label: "Status", from: "On", to: "Off" }],
      effects: ["Less protection: Prices under 30.00 will no longer be blocked."],
    });
    await approvals.decide(asked.approvalId, "approved", owner);
    expect((await list()).some((b) => b.id === floorId)).toBe(false);
    expect((await list(true)).find((b) => b.id === floorId)).toMatchObject({ active: false, version: 2 });
    done(await run("create_product", { title: "Sample candle", variants: [{ price: "5" }] }, owner));
    // Agents no longer see it either.
    type Ctx2 = { rules: string[] };
    expect(done<Ctx2>(await run("get_brand_context", {}, member)).rules).not.toContain("Never sell under $30");
    done(await run("update_belief", { beliefId: floorId, baseVersion: 2, active: true }, owner));
    expect((await run("create_product", { title: "Another sample", variants: [{ price: "5" }] }, owner)).status).toBe("blocked");
  });

  it("a banned-supplier rule added here blocks that supplier, and the card names suppliers on record", async () => {
    done(await run("create_supplier", { name: "Brightwick Co." }, owner));
    const asked = pending(await run("add_belief", { kind: "rule", text: "Never buy from Brightwick", enforce: { type: "banned_supplier", names: ["brightwick co.", "Brightwick Co."] } }, member));
    expect(await cardFor(asked.approvalId)).toMatchObject({
      enforced: "Blocks these suppliers: brightwick co.",
      effects: [expect.stringMatching(/^Brightwick Co. is on your supplier list/)],
    });
    await approvals.decide(asked.approvalId, "approved", owner);
    expect(await run("create_supplier", { name: "BRIGHTWICK CO." }, owner)).toMatchObject({ status: "blocked" });
  });
});
