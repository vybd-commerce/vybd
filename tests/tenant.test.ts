import { randomUUID } from "node:crypto";
import { sql as drizzleSql, eq as sqlEq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql, type Tx } from "@/db";
import { ForbiddenError } from "@/lib/core/errors";
import { withBrand, withUser } from "@/lib/core/tenant";
import { createBrand, listBrands } from "@/lib/identity/brands";

/**
 * P0-3 done-when: a query under brand A's context returns zero rows of brand B, for every brand table.
 * Tests connect as the app role (vybd_app), exactly like the app.
 */

let alice: string;
let bob: string;
let brandA: string;
let brandB: string;

async function user(tag: string) {
  const [u] = await db.insert(schema.users).values({ email: `${tag}-${randomUUID()}@test.dev` }).returning();
  return u.id;
}

/** One row in every brand table, so each table has something to leak. */
async function fillBrand(tx: Tx, brandId: string, userId: string) {
  const [agent] = await tx.select().from(schema.agents).where(sqlEq(schema.agents.brandId, brandId));
  const [conv] = await tx.insert(schema.conversations).values({ brandId, agentId: agent.id, startedBy: userId }).returning();
  const [run] = await tx
    .insert(schema.runs)
    .values({ brandId, agentId: agent.id, conversationId: conv.id, principalId: userId, surface: "web" })
    .returning();
  await tx.insert(schema.runSteps).values({ brandId, runId: run.id, seq: 1, kind: "model_call", name: "claude" });
  await tx.insert(schema.messages).values({ brandId, conversationId: conv.id, role: "user", authorId: userId, content: "secret" });
  const [action] = await tx
    .insert(schema.actions)
    .values({
      brandId,
      runId: run.id,
      principalId: userId,
      actorKind: "agent",
      actorId: agent.id,
      surface: "web",
      tool: "update_brief",
      actionClass: "write_knowledge",
      input: { price: "secret" },
      idempotencyKey: randomUUID(),
      verdict: "ask",
      status: "pending_approval",
    })
    .returning();
  await tx.insert(schema.approvals).values({ brandId, actionId: action.id });
  await tx.insert(schema.policies).values({ brandId, actionClass: "draft", mode: "ask", version: 1, createdBy: userId });
  const [own] = await tx.select({ businessId: schema.brands.businessId }).from(schema.brands).where(sqlEq(schema.brands.id, brandId));
  await tx.insert(schema.brainSync).values({ recordType: "brief", recordId: brandId, businessId: own.businessId, brandId, fingerprint: "v1", version: 1 });
  const [belief] = await tx.insert(schema.beliefs).values({ brandId, kind: "rule", text: "secret floor", check: { type: "price_floor", minCents: 3000 } }).returning();
  await tx.insert(schema.beliefVersions).values({ brandId, beliefId: belief.id, version: 1, kind: "rule", text: "secret floor", active: true });
  const [item] = await tx.insert(schema.knowledgeItems).values({ brandId, title: "secret item", createdBy: userId }).returning();
  await tx.insert(schema.knowledgeVersions).values({ brandId, itemId: item.id, version: 1, title: "secret item", text: "secret text", authorId: userId });
  await tx.insert(schema.knowledgeChunks).values({ brandId, itemId: item.id, version: 1, ordinal: 0, title: "secret item", text: "secret text" });
  await tx.insert(schema.knowledgeFiles).values({ brandId, itemId: item.id, name: "secret.pdf", mime: "application/pdf", size: 1, sha256: "x", storageKey: "k", textChars: 1 });
  const [product] = await tx.insert(schema.products).values({ brandId, title: "secret product", handle: "secret-product", createdBy: userId }).returning();
  const [variant] = await tx
    .insert(schema.productVariants)
    .values({ brandId, productId: product.id, position: 1, title: "Default", sku: "SECRET-1", price: "99.00" })
    .returning();
  const [supplier] = await tx.insert(schema.suppliers).values({ brandId, name: "secret supplier", createdBy: userId }).returning();
  await tx.insert(schema.variantSuppliers).values({ brandId, variantId: variant.id, supplierId: supplier.id, position: 1 });
  await tx.insert(schema.productVersions).values({ brandId, productId: product.id, version: 1, snapshot: {}, authorId: userId });
  await tx.insert(schema.invites).values({ tokenHash: randomUUID(), brandId, createdBy: userId, expiresAt: new Date(Date.now() + 86400_000) });
  await tx.insert(schema.memories).values({ brandId, userId, text: "secret note" });
  await tx.insert(schema.tasks).values({ brandId, title: "secret task", createdBy: userId, assigneeId: userId });
  await tx.insert(schema.researchClaims).values({ brandId, userId, kind: "competitors", subject: "secret rival", field: "price", claim: "$1" });
  await tx.insert(schema.researchReviews).values({ brandId, actionId: action.id, reviewerId: userId, struck: [] });
  await tx.insert(schema.researchReviewers).values({ brandId, userId, addedBy: userId });
  const [storm] = await tx.insert(schema.brainstorms).values({ brandId, userId, kind: "name", topic: "secret names" }).returning();
  await tx.insert(schema.ideas).values({ brandId, brainstormId: storm.id, userId, text: "secret idea" });
  await tx.insert(schema.drafts).values({ brandId, userId, channel: "post", body: "secret copy" });
  await tx.insert(schema.pricePlans).values({ brandId, userId, name: "secret plan", prices: [40], costs: { unitCost: 9 } });
  await tx.insert(schema.interviews).values({ brandId, userId, who: "secret buyer", quotes: ["secret quote"] });
  await tx.insert(schema.personas).values({ brandId, userId, name: "secret persona", summary: "secret" });
  const [rival] = await tx.insert(schema.competitors).values({ brandId, name: "secret rival", createdBy: userId }).returning();
  await tx
    .insert(schema.competitorFacts)
    .values({ brandId, competitorId: rival.id, field: "price", claim: "$1", sourceUrl: "https://x.example", quote: "$1", checkedAt: new Date(), addedBy: userId });
  const [usage] = await tx.insert(schema.usageEvents).values({ brandId, runId: run.id, kind: "model", model: "claude", costUsd: "0.01" }).returning();
  await tx.insert(schema.creditLedger).values({ brandId, delta: "-1", reason: "usage", usageEventId: usage.id });
  const [job] = await tx.insert(schema.jobs).values({ brandId, type: "find_suppliers", spec: { details: "secret" }, priceCents: 14900, etaDays: 7 }).returning();
  await tx.insert(schema.jobEvents).values({ brandId, jobId: job.id, kind: "status", payload: { to: "quoted" }, actorKind: "person", actorId: userId });
}


/** Every table in public with a brand_id column, read from the catalog so a new table can't be missed. */
async function brandTables(): Promise<string[]> {
  const rows = await sql<{ table_name: string }[]>`
    select table_name from information_schema.columns
    where table_schema = 'public' and column_name = 'brand_id' order by table_name`;
  return rows.map((r) => r.table_name);
}

beforeAll(async () => {
  alice = await user("alice");
  bob = await user("bob");
  brandA = (await createBrand(alice, { name: "Rootwell" })).id;
  brandB = (await createBrand(bob, { name: "Other Co" })).id;
  await withBrand({ brandId: brandA, userId: alice }, (tx) => fillBrand(tx, brandA, alice));
  await withBrand({ brandId: brandB, userId: bob }, (tx) => fillBrand(tx, brandB, bob));
});

afterAll(async () => {
  await sql.end();
});

describe("row-level security coverage", () => {
  it("protects every table that has brand_id, plus brands, with forced RLS and a policy", async () => {
    const tables = [...(await brandTables()), "brands"];
    expect(tables.length).toBeGreaterThanOrEqual(15);
    const rows = await sql<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean; policies: number }[]>`
      select c.relname, c.relrowsecurity, c.relforcerowsecurity,
             (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = any(${tables})`;
    expect(rows).toHaveLength(tables.length);
    for (const r of rows) {
      expect({ table: r.relname, rls: r.relrowsecurity, force: r.relforcerowsecurity }).toEqual({ table: r.relname, rls: true, force: true });
      expect(r.policies, r.relname).toBeGreaterThan(0);
    }
  });

  it("runs tests as a role that can't bypass RLS", async () => {
    const [me] = await sql<{ rolsuper: boolean; rolbypassrls: boolean; owner: boolean }[]>`
      select rolsuper, rolbypassrls,
             exists (select 1 from pg_tables where schemaname = 'public' and tableowner = current_user) as owner
      from pg_roles where rolname = current_user`;
    expect(me).toEqual({ rolsuper: false, rolbypassrls: false, owner: false });
  });
});

describe("brand isolation", () => {
  it("shows brand A nothing of brand B, in every brand table", async () => {
    const tables = await brandTables();
    await withBrand({ brandId: brandA, userId: alice }, async (tx) => {
      for (const t of tables) {
        const [own] = await tx.execute<{ n: number }>(rawCount(t, "="));
        const [other] = await tx.execute<{ n: number }>(rawCount(t, "<>"));
        expect(Number(own.n), `${t}: own rows`).toBeGreaterThan(0);
        expect(Number(other.n), `${t}: other brand's rows`).toBe(0);
      }
      const brands = await tx.select().from(schema.brands);
      expect(brands.map((b) => b.id)).toEqual([brandA]);
    });
  });

  it("can't update or delete another brand's rows, even by id", async () => {
    const [bMessage] = await withBrand({ brandId: brandB, userId: bob }, (tx) => tx.select().from(schema.messages));
    await withBrand({ brandId: brandA, userId: alice }, async (tx) => {
      const updated = await tx.update(schema.messages).set({ content: "pwned" }).where(sqlEq(schema.messages.id, bMessage.id)).returning();
      const deleted = await tx.delete(schema.messages).where(sqlEq(schema.messages.id, bMessage.id)).returning();
      expect(updated).toHaveLength(0);
      expect(deleted).toHaveLength(0);
    });
    const [still] = await withBrand({ brandId: brandB, userId: bob }, (tx) =>
      tx.select().from(schema.messages).where(sqlEq(schema.messages.id, bMessage.id)),
    );
    expect(still.content).toBe("secret");
  });

  it("can't write a row into another brand", async () => {
    await expectDbError(
      withBrand({ brandId: brandA, userId: alice }, (tx) =>
        tx.insert(schema.policies).values({ brandId: brandB, actionClass: "draft", mode: "auto", version: 99 }),
      ),
      /violates row-level security policy/,
    );
  });

  it("shows nothing without a brand context", async () => {
    for (const t of [...(await brandTables()), "brands"]) {
      const [r] = await sql.unsafe(`select count(*)::int as n from ${t}`);
      expect(r.n, t).toBe(0);
    }
  });

  it("refuses a brand context to a non-member", async () => {
    await expect(withBrand({ brandId: brandB, userId: alice }, async () => "in")).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("brands", () => {
  it("lists only the user's own brands", async () => {
    expect((await listBrands(alice)).map((b) => b.id)).toEqual([brandA]);
    expect((await listBrands(bob)).map((b) => b.id)).toEqual([brandB]);
  });

  it("outside a brand, a user sees only their own memberships", async () => {
    const rows = await withUser(alice, (tx) => tx.select().from(schema.members));
    expect(rows.map((m) => m.brandId)).toEqual([brandA]);
  });

  it("creates the owner, the brand agent, brief v1 and an audit event", async () => {
    await withBrand({ brandId: brandA, userId: alice }, async (tx, role) => {
      expect(role).toBe("owner");
      const agents = await tx.select().from(schema.agents);
      expect(agents.map((a) => a.kind)).toEqual(["brand"]);
      const briefs = await tx.select().from(schema.briefVersions);
      expect(briefs.map((b) => b.version)).toEqual([1]);
      const events = await tx.select().from(schema.auditEvents);
      expect(events.map((e) => e.event)).toContain("identity.brand.created");
    });
  });
});

describe("audit log", () => {
  it("is append-only for the app", async () => {
    await expectDbError(
      withBrand({ brandId: brandA, userId: alice }, (tx) => tx.update(schema.auditEvents).set({ event: "edited" })),
      /permission denied for table audit_events/,
    );
    await expectDbError(
      withBrand({ brandId: brandA, userId: alice }, (tx) => tx.delete(schema.auditEvents)),
      /permission denied for table audit_events/,
    );
  });
});

/** Drizzle wraps Postgres errors; the database's own message is on `cause`. */
async function expectDbError(p: Promise<unknown>, message: RegExp) {
  const err = await p.then(
    () => null,
    (e: unknown) => e as Error & { cause?: Error },
  );
  expect(err, "expected the database to refuse").not.toBeNull();
  expect(err?.cause?.message ?? err?.message).toMatch(message);
}

function rawCount(table: string, op: "=" | "<>") {
  if (!/^[a-z_]+$/.test(table)) throw new Error("bad table name");
  return drizzleSql.raw(`select count(*)::int as n from ${table} where brand_id ${op} app_brand_id()`);
}
