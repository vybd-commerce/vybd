import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq, sql as dsql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import { batches, briefData, RECORD_TYPES, setBrainClient, syncBrain, syncScope, type BrainClient, type RecordEvent } from "@/lib/brain";
import type { Ctx, ToolOutcome } from "@/lib/contracts";
import { personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { BRIEF_FIELDS } from "@/lib/knowledge";
import { runner } from "@/lib/system";

/** The brain's copy of brand records (vybd-brain CONTRACT.md §4): what goes, what never goes, and in what order. */

const run = (tool: string, input: unknown, ctx: Ctx) => runner.run(tool, input, ctx, { idempotencyKey: randomUUID() });
const done = <T = Record<string, unknown>>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};

/** A brain that keeps the contract's ordering rules (§4.3) and records every call. */
function fakeBrain() {
  const have = new Map<string, { version: number; op: string }>();
  const calls = { link: [] as { business: string; body: { name: string; brands: { id: string; name: string }[] } }[], events: [] as RecordEvent[][] };
  let down = false;
  let reject: ((e: RecordEvent) => string | null) | null = null;
  const client: BrainClient = {
    async link(business, body) {
      if (down) throw new Error("brain down");
      calls.link.push({ business, body });
      return { business, brands: body.brands.map((b) => b.id) };
    },
    async events(events) {
      if (down) throw new Error("brain down");
      calls.events.push(events);
      return {
        results: events.map((e) => {
          const why = reject?.(e);
          if (why) return { id: e.id, status: "rejected" as const, error: why };
          const key = `${e.record.type}:${e.record.id}`;
          const h = have.get(key);
          if (h && (e.record.version < h.version || (e.record.version === h.version && (e.op === h.op || e.op === "upsert"))))
            return { id: e.id, status: e.record.version === h.version && e.op === h.op ? ("duplicate" as const) : ("stale" as const) };
          have.set(key, { version: e.record.version, op: e.op });
          return { id: e.id, status: "applied" as const };
        }),
      };
    },
    async search() {
      return { results: [] };
    },
    async ask() {
      return { answer: "", sources: [] };
    },
  };
  return {
    client,
    calls,
    have,
    setDown: (v: boolean) => void (down = v),
    setReject: (f: typeof reject) => void (reject = f),
    sent: () => calls.events.flat(),
  };
}

let brandId: string;
let businessId: string;
let owner: Ctx;

beforeAll(async () => {
  const [u] = await db.insert(schema.users).values({ email: `brain-owner-${randomUUID()}@test.dev` }).returning();
  brandId = (await createBrand(u.id, { name: "Memory Co" })).id;
  owner = personCtx({ brandId, userId: u.id, role: "owner", surface: "web" });
  businessId = await withBrand({ brandId, userId: u.id }, async (tx) => {
    const [b] = await tx.select({ businessId: schema.brands.businessId }).from(schema.brands).where(eq(schema.brands.id, brandId));
    return b.businessId;
  });
});

afterAll(async () => {
  await sql.end();
});

describe("pure helpers", () => {
  it("reads which businesses to sync: none by default, 'all', or a list of ids", () => {
    const id = randomUUID();
    expect(syncScope({})).toBeNull();
    expect(syncScope({ BRAIN_SYNC_BUSINESSES: "all" })).toBe("all");
    expect(syncScope({ BRAIN_SYNC_BUSINESSES: ` ${id}, not-an-id ` })).toEqual([id]);
    expect(syncScope({ BRAIN_SYNC_BUSINESSES: "junk" })).toBeNull();
  });

  it("keeps only brief fields the brain knows, in the shapes it accepts", () => {
    expect(briefData({ oneLiner: "  Candles  ", tagline: "x", competitors: ["A", " ", 3, "B"], channels: "Shopify", goals: "" })).toEqual({
      fields: { oneLiner: "Candles", competitors: ["A", "B"], channels: ["Shopify"] },
    });
    expect(briefData(null)).toEqual({ fields: {} });
  });

  it("splits batches by count and size", () => {
    const e = (n: number) => ({ id: randomUUID(), data: { text: "x".repeat(n) } }) as unknown as RecordEvent;
    expect(batches(Array.from({ length: 250 }, () => e(10))).map((b) => b.length)).toEqual([100, 100, 50]);
    expect(batches([e(500_000), e(500_000), e(10)]).map((b) => b.length)).toEqual([1, 2]);
  });

  it("matches the brain's JSON Schemas (copies in src/lib/brain/json-schema)", () => {
    const events = JSON.parse(readFileSync("src/lib/brain/json-schema/record-events.json", "utf8"));
    expect(events.$defs.event.properties.record.properties.type.enum).toEqual([...RECORD_TYPES]);
    expect(Object.keys(events.$defs.brief.properties.fields.properties).sort()).toEqual([...BRIEF_FIELDS].sort());
    expect(Object.keys(events.$defs.product.properties.variants.items.properties)).not.toContain("cost");
  });
});

describe("syncBrain", () => {
  let fake: ReturnType<typeof fakeBrain>;
  let shared: string;
  let restricted: string;
  let productId: string;

  beforeAll(async () => {
    done(await run("update_brief", { fields: { oneLiner: "Soy candles for small flats", competitors: ["Boy Smells"] } }, owner));
    done(await run("add_belief", { kind: "rule", text: "Never discount more than 20%" }, owner));
    const add = async (item: Record<string, unknown>) =>
      done<{ added: { itemId: string }[] }>(await run("add_knowledge", { items: [item] }, owner)).added[0].itemId;
    shared = await add({ title: "Wholesale terms", text: "Wholesale is 50% of retail, net 30." });
    restricted = await add({ title: "Margin sheet", text: "Unit cost is $9.80.", visibility: "restricted" });
    productId = done<{ productId: string }>(
      await run("create_product", { title: "Oak candle", options: ["Size"], variants: [{ options: ["8 oz"], price: "38", sku: `OAK-${randomUUID().slice(0, 6)}` }] }, owner),
    ).productId;
  });

  beforeEach(() => {
    fake = fakeBrain();
  });

  it("sends nothing when the brain is off or no business is listed", async () => {
    expect(await syncBrain({ client: null, scope: "all" })).toMatchObject({ sent: 0 });
    expect(await syncBrain({ client: fake.client, scope: null })).toMatchObject({ sent: 0 });
    expect(await syncBrain({ client: fake.client, scope: [randomUUID()] })).toMatchObject({ sent: 0 });
    expect(fake.calls.events).toEqual([]);
  });

  it("brain down: nothing is marked, and the next pass sends everything", async () => {
    fake.setDown(true);
    expect(await syncBrain({ client: fake.client, scope: [businessId] })).toMatchObject({ applied: 0 });
    fake.setDown(false);
    const first = await syncBrain({ client: fake.client, scope: [businessId] });
    expect(first).toMatchObject({ failed: 0, rejected: 0 });
    expect(first.applied).toBeGreaterThanOrEqual(4); // brief, belief, the visible knowledge item, product
    expect(fake.sent().map((e) => e.record.id)).not.toContain(restricted);
    expect(await syncBrain({ client: fake.client, scope: [businessId] })).toMatchObject({ sent: 0 });
  });

  it("first pass: the right records, the right shapes, nothing restricted", async () => {
    // Use a fresh business so this pass is its backfill.
    const [u] = await db.insert(schema.users).values({ email: `brain-2-${randomUUID()}@test.dev` }).returning();
    const b2 = (await createBrand(u.id, { name: "Second Co" })).id;
    const o2 = personCtx({ brandId: b2, userId: u.id, role: "owner", surface: "web" });
    const biz2 = await withBrand({ brandId: b2, userId: u.id }, async (tx) => (await tx.select().from(schema.brands).where(eq(schema.brands.id, b2)))[0].businessId);
    done(await run("update_brief", { fields: { oneLiner: "Linen for hotels" } }, o2));
    done(await run("add_knowledge", { items: [{ title: "Payment terms", text: "Hotels pay net 45." }, { title: "Costs", text: "Cost is $4.", visibility: "restricted" }] }, o2));
    done(await run("create_product", { title: "Sheet set", options: ["Size"], variants: [{ options: ["King"], price: "120.5" }] }, o2));

    const r = await syncBrain({ client: fake.client, scope: [biz2] });
    expect(r).toMatchObject({ rejected: 0, failed: 0 });
    expect(fake.calls.link).toEqual([{ business: biz2, body: { name: expect.any(String), brands: [{ id: b2, name: "Second Co" }] } }]);
    const sent = fake.sent();
    expect(sent.every((e) => e.business === biz2 && e.brand === b2 && e.op === "upsert" && e.record.version === 1)).toBe(true);
    const byType = (t: string) => sent.filter((e) => e.record.type === t);
    expect(byType("brief")).toHaveLength(1);
    expect(byType("brief")[0]).toMatchObject({ record: { id: b2 }, data: { fields: { oneLiner: "Linen for hotels" } } });
    expect(byType("knowledge").map((e) => e.data?.title)).toEqual(["Payment terms"]);
    expect(byType("knowledge")[0].data).toMatchObject({ text: "Hotels pay net 45.", trust: "internal" });
    expect(byType("product")[0].data).toMatchObject({ title: "Sheet set", currency: "USD", variants: [{ title: "King", price: "120.50" }] });
    expect(JSON.stringify(sent)).not.toMatch(/cost|inventory|Cost is \$4/i);
    const [space] = await db.execute<{ space_id: string }>(dsql`select space_id from brain_business(${biz2}::uuid)`);
    expect(space.space_id).toBe(biz2);

    expect(await syncBrain({ client: fake.client, scope: [biz2] })).toMatchObject({ sent: 0 });
  });

  it("sends a changed record as the next version, and a deleted or hidden one as a delete", async () => {
    await syncBrain({ client: fake.client, scope: [businessId] }); // whatever is left from setup
    fake.calls.events.length = 0;
    done(await run("update_knowledge_item", { itemId: shared, text: "Wholesale is 45% of retail, net 15." }, owner));
    await syncBrain({ client: fake.client, scope: [businessId] });
    let sent = fake.sent();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ op: "upsert", record: { type: "knowledge", id: shared }, data: { text: "Wholesale is 45% of retail, net 15." } });
    const v = sent[0].record.version;

    fake.calls.events.length = 0;
    done(await run("delete_knowledge_item", { itemId: shared }, owner));
    done(await run("delete_product", { productId }, owner));
    await syncBrain({ client: fake.client, scope: [businessId] });
    sent = fake.sent();
    expect(sent.map((e) => [e.record.type, e.op])).toEqual(expect.arrayContaining([["knowledge", "delete"], ["product", "delete"]]));
    expect(sent.find((e) => e.record.id === shared)).toMatchObject({ record: { version: v + 1 } });
    expect(sent.every((e) => e.data === undefined)).toBe(true);
    expect(sent.map((e) => e.record.id)).not.toContain(restricted);
  });

  it("a rejected record is logged and not resent until it changes", async () => {
    const [u] = await db.insert(schema.users).values({ email: `brain-3-${randomUUID()}@test.dev` }).returning();
    const b3 = (await createBrand(u.id, { name: "Third Co" })).id;
    const o3 = personCtx({ brandId: b3, userId: u.id, role: "owner", surface: "web" });
    const biz3 = await withBrand({ brandId: b3, userId: u.id }, async (tx) => (await tx.select().from(schema.brands).where(eq(schema.brands.id, b3)))[0].businessId);
    done(await run("add_belief", { kind: "voice", text: "Quiet" }, o3));
    fake.setReject((e) => (e.record.type === "belief" ? "data.text: too dull" : null));
    expect(await syncBrain({ client: fake.client, scope: [biz3] })).toMatchObject({ rejected: 1 });
    fake.calls.events.length = 0;
    expect(await syncBrain({ client: fake.client, scope: [biz3] })).toMatchObject({ sent: 0 });
  });
});

describe("search_business_memory", () => {
  const seen: { sources?: string[]; brand?: string; business: string }[] = [];
  const client: BrainClient = {
    link: async (business, body) => ({ business, brands: body.brands.map((b) => b.id) }),
    events: async (events) => ({ results: events.map((e) => ({ id: e.id, status: "applied" as const })) }),
    async search(s) {
      seen.push(s);
      return {
        results: [
          { text: "Supplier invoices are paid on Fridays.", kind: "decision", section: "decisions", score: 0.9, source: { kind: "team_chat" as const, author: "Ravi", at: "2026-12-20T10:00:00Z" } },
        ],
      };
    },
    ask: async () => ({ answer: "", sources: [] }),
  };
  let contractor: Ctx;

  beforeAll(async () => {
    const [u] = await db.insert(schema.users).values({ email: `brain-contractor-${randomUUID()}@test.dev` }).returning();
    await withBrand({ brandId, userId: owner.principalId }, (tx) => tx.insert(schema.members).values({ brandId, userId: u.id, role: "member" }));
    contractor = personCtx({ brandId, userId: u.id, role: "member", surface: "web" });
  });

  afterEach(() => {
    setBrainClient(undefined);
    delete process.env.BRAIN_SYNC_BUSINESSES;
    seen.length = 0;
  });

  it("says it isn't connected when the brain is off or the business isn't listed", async () => {
    setBrainClient(null);
    expect(done(await run("search_business_memory", { query: "invoices" }, owner))).toMatchObject({ connected: false, hits: [] });
    setBrainClient(client);
    expect(done(await run("search_business_memory", { query: "invoices" }, owner))).toMatchObject({ connected: false });
    expect(seen).toEqual([]);
  });

  it("searches the brand and its team chat for business members, records only for people on one brand", async () => {
    setBrainClient(client);
    process.env.BRAIN_SYNC_BUSINESSES = businessId;
    const out = done<{ connected: boolean; hits: { source: { kind: string } }[] }>(await run("search_business_memory", { query: "invoices" }, owner));
    expect(out.connected).toBe(true);
    expect(out.hits[0].source.kind).toBe("team_chat");
    expect(seen[0]).toMatchObject({ business: businessId, brand: brandId, sources: ["records", "team_chat"] });
    done(await run("search_business_memory", { query: "invoices" }, contractor));
    expect(seen[1]).toMatchObject({ business: businessId, brand: brandId, sources: ["records"] });
  });
});
