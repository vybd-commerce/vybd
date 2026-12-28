import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import { personCtx } from "@/lib/core/ctx";
import { withBrand, withUser } from "@/lib/core/tenant";
import { createBrand, getBusiness, listBusinesses, updateBusiness } from "@/lib/identity/brands";
import { runner } from "@/lib/system";

/** Businesses above brands: a business holds brands and a team; each person sees only the businesses they're on. */

const tag = randomUUID().slice(0, 8);
const user = async (email: string) => (await db.insert(schema.users).values({ email }).returning())[0].id;

let owner: string;
let admin: string;
let member: string;
let outsider: string;
let businessId: string;
let firstBrand: string;

beforeAll(async () => {
  owner = await user(`b-owner-${tag}@test.dev`);
  admin = await user(`b-admin-${tag}@test.dev`);
  member = await user(`b-member-${tag}@test.dev`);
  outsider = await user(`b-out-${tag}@test.dev`);
  const brand = await createBrand(owner, { name: "Dosa Corner" });
  firstBrand = brand.id;
  businessId = brand.businessId;
});

afterAll(async () => {
  await sql.end();
});

describe("businesses", () => {
  it("gives a new brand a business of its own, named after it, with its creator as owner", async () => {
    const list = await listBusinesses(owner);
    const biz = list.find((b) => b.id === businessId);
    expect(biz).toMatchObject({ name: "Dosa Corner", role: "owner", brainLinked: false });
    expect(biz?.brands.map((b) => b.id)).toEqual([firstBrand]);
  });

  it("lets the owner add people to the business, and a new brand there takes in the team", async () => {
    await withUser(owner, (tx) =>
      tx.insert(schema.businessMembers).values([
        { businessId, userId: admin, role: "admin" },
        { businessId, userId: member, role: "member" },
      ]),
    );
    const second = await createBrand(owner, { name: "Dosa Corner Catering", businessId });
    expect(second.businessId).toBe(businessId);
    const roles = await withBrand({ brandId: second.id, userId: owner }, (tx) =>
      tx.select({ userId: schema.members.userId, role: schema.members.role }).from(schema.members).where(eq(schema.members.brandId, second.id)),
    );
    expect(Object.fromEntries(roles.map((r) => [r.userId, r.role]))).toEqual({ [owner]: "owner", [admin]: "admin", [member]: "member" });
    // The first brand's team is unchanged: joining a business doesn't open brands made before you joined.
    const first = await withBrand({ brandId: firstBrand, userId: owner }, (tx) =>
      tx.select({ userId: schema.members.userId }).from(schema.members).where(eq(schema.members.brandId, firstBrand)),
    );
    expect(first.map((r) => r.userId)).toEqual([owner]);
  });

  it("lets an admin add a brand, but not a member or an outsider", async () => {
    const byAdmin = await createBrand(admin, { name: "Dosa Corner Pop-up", businessId });
    expect(byAdmin.businessId).toBe(businessId);
    await expect(createBrand(member, { name: "Nope", businessId })).rejects.toMatchObject({ status: 403 });
    await expect(createBrand(outsider, { name: "Nope", businessId })).rejects.toMatchObject({ status: 403 });
  });

  it("hides a business and its team from outsiders", async () => {
    expect(await listBusinesses(outsider)).toEqual([]);
    expect(await getBusiness(outsider, businessId)).toBeNull();
    const seen = await withUser(outsider, async (tx) => ({
      businesses: await tx.select().from(schema.businesses).where(eq(schema.businesses.id, businessId)),
      team: await tx.select().from(schema.businessMembers).where(eq(schema.businessMembers.businessId, businessId)),
    }));
    expect(seen).toEqual({ businesses: [], team: [] });
  });

  it("shows a member the business, its team, and only the brands they're on", async () => {
    const biz = await getBusiness(member, businessId);
    expect(biz?.role).toBe("member");
    expect(biz?.team).toHaveLength(3);
    expect(biz?.brands.map((b) => b.name)).toEqual(["Dosa Corner Catering", "Dosa Corner Pop-up"]);
  });

  it("stops an outsider from adding themselves to someone else's business", async () => {
    await expect(
      withUser(outsider, (tx) => tx.insert(schema.businessMembers).values({ businessId, userId: outsider, role: "owner" })),
    ).rejects.toThrow();
    await expect(
      withUser(member, (tx) => tx.update(schema.businessMembers).set({ role: "owner" }).where(and(eq(schema.businessMembers.businessId, businessId), eq(schema.businessMembers.userId, member)))),
    ).resolves.toBeDefined();
    expect((await getBusiness(member, businessId))?.role).toBe("member");
  });

  it("lets owners and admins rename it and link its brain space, and no one else", async () => {
    await updateBusiness(admin, businessId, { name: "Dosa Corner LLC", brainSpaceId: `biz_test_${tag}` });
    expect(await getBusiness(owner, businessId)).toMatchObject({ name: "Dosa Corner LLC", brainSpaceId: `biz_test_${tag}` });
    await expect(updateBusiness(member, businessId, { name: "Mine" })).rejects.toMatchObject({ status: 403 });
    await expect(updateBusiness(outsider, businessId, { name: "Mine" })).rejects.toMatchObject({ status: 403 });
    await expect(updateBusiness(owner, businessId, { brainSpaceId: "not a space" })).rejects.toThrow(/biz_/);
    await updateBusiness(owner, businessId, { brainSpaceId: "" });
    expect((await getBusiness(owner, businessId))?.brainSpaceId).toBeNull();
  });

  it("tells get_brand_context which business the brand belongs to", async () => {
    const ctx = personCtx({ brandId: firstBrand, userId: owner, role: "owner", surface: "web" });
    const out = await runner.run("get_brand_context", {}, ctx, { idempotencyKey: randomUUID() });
    expect(out.status).toBe("done");
    expect((out as { output: { business: unknown } }).output.business).toEqual({ id: businessId, name: "Dosa Corner LLC" });
  });
});
