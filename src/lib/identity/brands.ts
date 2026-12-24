import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { schema } from "@/db";
import type { Actor } from "@/lib/contracts";
import { audit, withNewBrand, withUser } from "@/lib/core";

function slugify(name: string) {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${base || "brand"}-${randomBytes(3).toString("hex")}`;
}

/** Creates a brand with its owner, its brand agent and an empty brief, in one transaction. */
export async function createBrand(userId: string, input: { name: string }, actor: Actor = { kind: "person", id: userId }) {
  const name = input.name.trim().slice(0, 100);
  if (!name) throw new Error("A brand needs a name");
  const id = randomUUID();
  return withNewBrand(id, userId, async (tx) => {
    const [brand] = await tx.insert(schema.brands).values({ id, name, slug: slugify(name), createdBy: userId }).returning();
    await tx.insert(schema.members).values({ brandId: id, userId, role: "owner" });
    const [agent] = await tx
      .insert(schema.agents)
      .values({ brandId: id, kind: "brand", name: `${name} agent` })
      .returning({ id: schema.agents.id });
    await tx.insert(schema.briefVersions).values({ brandId: id, version: 1, fields: {}, source: "user_edit", authorId: userId });
    await audit(tx, {
      brandId: id,
      principalId: userId,
      actor,
      event: "identity.brand.created",
      refs: { agentId: agent.id },
    });
    return brand;
  });
}

/** The brands this user belongs to, with their role. */
export async function listBrands(userId: string) {
  return withUser(userId, (tx) =>
    tx
      .select({ id: schema.brands.id, name: schema.brands.name, slug: schema.brands.slug, stage: schema.brands.stage, role: schema.members.role })
      .from(schema.members)
      .innerJoin(schema.brands, eq(schema.brands.id, schema.members.brandId))
      .where(eq(schema.members.userId, userId))
      .orderBy(schema.brands.createdAt),
  );
}
