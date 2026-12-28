import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { schema } from "@/db";
import { DEFAULT_LANES, type Actor } from "@/lib/contracts";
import { ForbiddenError, audit, withNewBrand, withUser } from "@/lib/core";

function slugify(name: string) {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${base || "brand"}-${randomBytes(3).toString("hex")}`;
}

/**
 * Creates a brand with its owner, its brand agent and an empty brief, in one transaction. With a businessId the brand
 * joins that business (the person must be its owner or admin) and the business's team joins the brand: its other
 * owners and admins as admins, its members as members. Without one, it gets a new business of its own, named after it.
 */
export async function createBrand(
  userId: string,
  input: { name: string; businessId?: string },
  actor: Actor = { kind: "person", id: userId },
) {
  const name = input.name.trim().slice(0, 100);
  if (!name) throw new Error("A brand needs a name");
  const id = randomUUID();
  return withNewBrand(id, userId, async (tx) => {
    let businessId = input.businessId;
    let team: { userId: string; role: "owner" | "admin" | "member" }[] = [];
    if (businessId) {
      team = await tx
        .select({ userId: schema.businessMembers.userId, role: schema.businessMembers.role })
        .from(schema.businessMembers)
        .where(eq(schema.businessMembers.businessId, businessId));
      const me = team.find((m) => m.userId === userId);
      if (!me || me.role === "member") throw new ForbiddenError("Only the business's owner or an admin can add a brand to it");
    } else {
      const [biz] = await tx.insert(schema.businesses).values({ name, createdBy: userId }).returning({ id: schema.businesses.id });
      businessId = biz.id;
      await tx.insert(schema.businessMembers).values({ businessId, userId, role: "owner" });
    }
    const [brand] = await tx
      .insert(schema.brands)
      .values({ id, businessId, name, slug: slugify(name), createdBy: userId })
      .returning();
    await tx.insert(schema.members).values([
      { brandId: id, userId, role: "owner" as const },
      ...team.filter((m) => m.userId !== userId).map((m) => ({ brandId: id, userId: m.userId, role: m.role === "member" ? ("member" as const) : ("admin" as const) })),
    ]);
    const [agent] = await tx
      .insert(schema.agents)
      .values({ brandId: id, kind: "brand", name: `${name} agent` })
      .returning({ id: schema.agents.id });
    await tx.insert(schema.briefVersions).values({ brandId: id, version: 1, fields: {}, source: "user_edit", authorId: userId });
    await tx.insert(schema.lanes).values(DEFAULT_LANES.map((l, position) => ({ brandId: id, ...l, position })));
    await audit(tx, {
      brandId: id,
      principalId: userId,
      actor,
      event: "identity.brand.created",
      refs: { agentId: agent.id, businessId },
    });
    return brand;
  });
}

/** The brands this user belongs to, with their role. */
export async function listBrands(userId: string) {
  return withUser(userId, (tx) =>
    tx
      .select({
        id: schema.brands.id,
        name: schema.brands.name,
        slug: schema.brands.slug,
        stage: schema.brands.stage,
        role: schema.members.role,
        businessId: schema.brands.businessId,
      })
      .from(schema.members)
      .innerJoin(schema.brands, eq(schema.brands.id, schema.members.brandId))
      .where(eq(schema.members.userId, userId))
      .orderBy(schema.brands.createdAt),
  );
}

/** The businesses this person belongs to, with their role and the brands in each that they can open. */
export async function listBusinesses(userId: string) {
  return withUser(userId, async (tx) => {
    const rows = await tx
      .select({
        id: schema.businesses.id,
        name: schema.businesses.name,
        role: schema.businessMembers.role,
        brainLinked: schema.businesses.brainSpaceId,
      })
      .from(schema.businessMembers)
      .innerJoin(schema.businesses, eq(schema.businesses.id, schema.businessMembers.businessId))
      .where(eq(schema.businessMembers.userId, userId))
      .orderBy(schema.businesses.createdAt);
    if (!rows.length) return [];
    const brands = await tx
      .select({ id: schema.brands.id, name: schema.brands.name, stage: schema.brands.stage, businessId: schema.brands.businessId })
      .from(schema.members)
      .innerJoin(schema.brands, eq(schema.brands.id, schema.members.brandId))
      .where(and(eq(schema.members.userId, userId), inArray(schema.brands.businessId, rows.map((r) => r.id))))
      .orderBy(schema.brands.createdAt);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      role: r.role,
      brainLinked: Boolean(r.brainLinked),
      brands: brands.filter((b) => b.businessId === r.id).map(({ id, name, stage }) => ({ id, name, stage })),
    }));
  });
}

/** One business, for a person on its team: its brands, its team and its brain link. Null when they aren't on it. */
export async function getBusiness(userId: string, businessId: string) {
  return withUser(userId, async (tx) => {
    const [biz] = await tx.select().from(schema.businesses).where(eq(schema.businesses.id, businessId));
    const team = biz
      ? await tx
          .select({ userId: schema.users.id, name: schema.users.name, email: schema.users.email, role: schema.businessMembers.role })
          .from(schema.businessMembers)
          .innerJoin(schema.users, eq(schema.users.id, schema.businessMembers.userId))
          .where(eq(schema.businessMembers.businessId, businessId))
      : [];
    const me = team.find((m) => m.userId === userId);
    if (!biz || !me) return null;
    const brands = await tx
      .select({ id: schema.brands.id, name: schema.brands.name, stage: schema.brands.stage })
      .from(schema.members)
      .innerJoin(schema.brands, eq(schema.brands.id, schema.members.brandId))
      .where(and(eq(schema.members.userId, userId), eq(schema.brands.businessId, businessId)))
      .orderBy(schema.brands.createdAt);
    return { id: biz.id, name: biz.name, brainSpaceId: biz.brainSpaceId, role: me.role, team, brands, createdAt: biz.createdAt };
  });
}

const BRAIN_SPACE = /^biz_[A-Za-z0-9_-]{1,60}$/;

/** Renames a business or links it to its brain space. Owners and admins only; row-level security checks it too. */
export async function updateBusiness(userId: string, businessId: string, input: { name?: string; brainSpaceId?: string | null }) {
  const name = input.name?.trim().slice(0, 100);
  if (input.name !== undefined && !name) throw new Error("A business needs a name");
  const space = input.brainSpaceId?.trim() || null;
  if (space && !BRAIN_SPACE.test(space)) throw new Error("A brain space id looks like biz_… (letters, digits, _ and -)");
  return withUser(userId, async (tx) => {
    const updated = await tx
      .update(schema.businesses)
      .set({ ...(name ? { name } : {}), ...(input.brainSpaceId !== undefined ? { brainSpaceId: space } : {}) })
      .where(eq(schema.businesses.id, businessId))
      .returning({ id: schema.businesses.id });
    if (!updated.length) throw new ForbiddenError("Only the business's owner or an admin can change it");
    return updated[0];
  });
}
