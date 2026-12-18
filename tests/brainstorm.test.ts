import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, ToolOutcome } from "@/lib/contracts";
import { checkIdeas, normalize } from "@/lib/brainstorm/checks";
import { sweepIdeas } from "@/lib/brainstorm/store";
import { agentCtx, personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { ideasView } from "@/lib/surfaces/brainstorm";
import { createMcpServer } from "@/lib/surfaces/mcp";
import { runner } from "@/lib/system";

/** M4 brainstorms: private until shared, hard rules filter ideas, repeats skipped, clean-up, and the token budget. */

let brandId: string;
let ownerId: string;
let leoId: string;
let owner: Ctx;
let leo: Ctx;
let leoClaude: Ctx;
let ownerClaude: Ctx;
const tag = randomUUID().slice(0, 8);

const run = (tool: string, input: unknown, ctx: Ctx) => runner.run(tool, input, ctx, { idempotencyKey: randomUUID() });
const done = <T = Record<string, unknown>>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};
const user = async (email: string, name: string) => (await db.insert(schema.users).values({ email, name }).returning())[0].id;
type Saved = { brainstormId: string; saved: { id: string; text: string; flags: string[] }[]; dropped: { text: string; reason: string }[]; repeats: number };

beforeAll(async () => {
  ownerId = await user(`b-owner-${tag}@test.dev`, "Maya");
  brandId = (await createBrand(ownerId, { name: "Ideas Co" })).id;
  leoId = await user(`b-leo-${tag}@test.dev`, "Leo");
  await withBrand({ brandId, userId: ownerId }, async (tx) => {
    await tx.insert(schema.members).values({ brandId, userId: leoId, role: "member" });
    await tx.insert(schema.beliefs).values([
      { brandId, kind: "rule", text: "Never price under $30", check: { type: "price_floor", minCents: 3000 } },
      { brandId, kind: "rule", text: "Never use CheapWax Co", check: { type: "banned_supplier", names: ["CheapWax Co"] } },
      { brandId, kind: "voice", text: "Warm, plain, never salesy" },
    ]);
    await tx.insert(schema.competitors).values({ brandId, name: "Boy Smells" });
  });
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  leo = personCtx({ brandId, userId: leoId, role: "member", surface: "web" });
  const mcp = (userId: string, role: "owner" | "member") => agentCtx(personCtx({ brandId, userId, role, surface: "mcp", scopes: ["brand:read", "brand:write"] }), `mcp:client-${tag}`);
  leoClaude = mcp(leoId, "member");
  ownerClaude = mcp(ownerId, "owner");
});

afterAll(async () => {
  await sql.end();
});

describe("checks (no database)", () => {
  const rules = { minCents: 3000, bannedSuppliers: ["CheapWax Co"], competitorNames: ["Boy Smells"] };

  it("drops ideas that break a hard rule, skips repeats, flags rivals' names and long ones", () => {
    const v = checkIdeas(
      "product",
      [
        { text: "Mini candle", price: 18 },
        { text: "Refill pouch poured by CheapWax Co", price: 40 },
        { text: "Travel tin trio", price: 42, fit: 4, fresh: 3, clear: 5 },
        { text: "travel-tin TRIO!" },
        { text: "Already had" },
      ],
      rules,
      new Set([normalize("Already had")]),
    );
    expect(v.map((x) => x.outcome)).toEqual(["drop", "drop", "keep", "repeat", "repeat"]);
    expect(v[0]).toMatchObject({ reason: expect.stringContaining("$30 price floor") });
    expect(v[1]).toMatchObject({ reason: expect.stringContaining("CheapWax Co") });
    expect(v[2]).toMatchObject({ priceCents: 4200, scores: { fit: 4, fresh: 3, clear: 5 } });

    const names = checkIdeas("name", [{ text: "Boy Smells Good" }, { text: "Ember and the Very Long Winding Road Home" }], rules, new Set());
    expect(names[0]).toMatchObject({ outcome: "keep", flags: ["Close to a competitor's name: Boy Smells"] });
    expect(names[1]).toMatchObject({ outcome: "keep", flags: [expect.stringContaining("Long for a name")] });
  });
});

describe("brainstorm tools", () => {
  let first: Saved;

  it("start_brainstorm gives Claude the brand, the rules, the rivals and a method", async () => {
    const out = done<{ method: string; voice: string[]; rules: string[]; rivals: string[]; taken: string[] }>(await run("start_brainstorm", { kind: "name" }, leoClaude));
    expect(out.method).toMatch(/score each 1 to 5/);
    expect(out.voice).toEqual(["Warm, plain, never salesy"]);
    expect(out.rules).toHaveLength(2);
    expect(out.rivals).toEqual(["Boy Smells"]);
    expect(out.taken).toEqual([]);
  });

  it("save_ideas keeps a round privately, drops rule-breakers and skips repeats; more rounds add to it", async () => {
    first = done<Saved>(
      await run(
        "save_ideas",
        {
          kind: "product",
          topic: "A second product for spring",
          ideas: [
            { text: "Travel tin trio", why: "Gifts under $50", price: 42, fit: 4, fresh: 3, clear: 5 },
            { text: "Mini candle", price: 18 },
            { text: "Linen spray", price: 32, fit: 3, fresh: 4, clear: 4 },
          ],
        },
        leoClaude,
      ),
    );
    expect(first.saved.map((s) => s.text)).toEqual(["Travel tin trio", "Linen spray"]);
    expect(first.dropped).toEqual([{ text: "Mini candle", reason: expect.stringContaining("price floor") }]);

    const second = done<Saved>(await run("save_ideas", { brainstormId: first.brainstormId, kind: "product", topic: "x", ideas: [{ text: "Linen Spray" }, { text: "Wick trimmer", price: 30 }] }, leoClaude));
    expect(second).toMatchObject({ brainstormId: first.brainstormId, repeats: 1, saved: [{ text: "Wick trimmer" }] });

    // The action log keeps no copy of the ideas.
    const [row] = await withBrand({ brandId, userId: leoId }, (tx) => tx.select().from(schema.actions).where(eq(schema.actions.tool, "save_ideas")).limit(1));
    expect(JSON.stringify(row.input)).not.toContain("Travel tin");
  });

  it("is private until shared: not even the owner (or their Claude) sees it", async () => {
    expect((await ideasView(owner)).shared).toEqual([]);
    const ownerSees = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.ideas).where(eq(schema.ideas.brainstormId, first.brainstormId)));
    expect(ownerSees).toEqual([]);
    expect((await run("shortlist_idea", { ideaIds: [first.saved[0].id] }, ownerClaude)).status).toBe("failed");
    expect(done<{ taken: string[] }>(await run("start_brainstorm", { kind: "product" }, ownerClaude)).taken).toEqual([]);
  });

  it("only the author shortlists; Claude can't share, only the person on the web", async () => {
    expect(done(await run("shortlist_idea", { ideaIds: [first.saved[0].id] }, leoClaude))).toEqual({ changed: 1 });
    expect(done<{ shortlist: { text: string }[] }>(await run("start_brainstorm", { kind: "product" }, leoClaude)).shortlist).toEqual([{ id: first.saved[0].id, text: "Travel tin trio" }]);

    expect((await run("share_brainstorm", { brainstormId: first.brainstormId, shared: true }, leoClaude)).status).toBe("denied");
    expect((await run("share_brainstorm", { brainstormId: first.brainstormId, shared: true }, owner)).status).toBe("failed");
    expect(done(await run("share_brainstorm", { brainstormId: first.brainstormId, shared: true }, leo))).toEqual({ shared: true, changed: true });

    const seen = (await ideasView(owner)).shared;
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ by: "Leo", topic: "A second product for spring" });
    expect(seen[0].ideas[0]).toMatchObject({ text: "Travel tin trio", shortlisted: true, total: 12 });
    // Shared ideas count as taken for the team.
    expect(done<{ taken: string[] }>(await run("start_brainstorm", { kind: "product" }, ownerClaude)).taken).toContain("Linen spray");
    // But stay the author's: the owner can't change or delete them.
    expect((await run("shortlist_idea", { ideaIds: [first.saved[1].id] }, owner)).status).toBe("failed");
    expect((await run("delete_brainstorm", { brainstormId: first.brainstormId }, owner)).status).toBe("failed");

    done(await run("share_brainstorm", { brainstormId: first.brainstormId, shared: false }, leo));
    expect((await ideasView(owner)).shared).toEqual([]);
  });

  it("the author can delete a brainstorm with its ideas", async () => {
    const b = done<Saved>(await run("save_ideas", { kind: "tagline", topic: "Homepage", ideas: [{ text: "Slow evenings, poured by hand" }] }, leoClaude));
    expect(done(await run("delete_brainstorm", { brainstormId: b.brainstormId }, leo))).toEqual({ deleted: true });
    const left = await withBrand({ brandId, userId: leoId }, (tx) => tx.select().from(schema.ideas).where(eq(schema.ideas.brainstormId, b.brainstormId)));
    expect(left).toEqual([]);
  });
});

describe("keeping brainstorms small", () => {
  it("deletes unstarred ideas in unshared brainstorms after 60 days, and brainstorms left empty", async () => {
    const age = async (bid: string, days: number) => {
      const at = new Date(Date.now() - days * 86_400_000);
      await withBrand({ brandId, userId: leoId }, async (tx) => {
        await tx.update(schema.ideas).set({ createdAt: at }).where(eq(schema.ideas.brainstormId, bid));
        await tx.update(schema.brainstorms).set({ createdAt: at }).where(eq(schema.brainstorms.id, bid));
      });
    };
    const save = async (topic: string, texts: string[]) =>
      done<Saved>(await run("save_ideas", { kind: "angle", topic, ideas: texts.map((text) => ({ text: `${text} ${tag}` })) }, leoClaude));

    const young = await save("young", ["Gift for a new home"]);
    const old = await save("old", ["Sunday reset ritual", "Desk candle for focus"]);
    const oldShared = await save("old shared", ["Rainy day comfort"]);
    const allGone = await save("all gone", ["Date night at home"]);
    done(await run("shortlist_idea", { ideaIds: [old.saved[0].id] }, leoClaude));
    done(await run("share_brainstorm", { brainstormId: oldShared.brainstormId, shared: true }, leo));
    for (const b of [old, oldShared, allGone]) await age(b.brainstormId, 61);
    await age(young.brainstormId, 59);

    const swept = await sweepIdeas(new Date());
    expect(swept.find((s) => s.brandId === brandId)?.removed).toBe(2);
    const left = await withBrand({ brandId, userId: leoId }, async (tx) => ({
      ideas: (await tx.select({ text: schema.ideas.text }).from(schema.ideas).where(inArray(schema.ideas.brainstormId, [young, old, oldShared, allGone].map((b) => b.brainstormId)))).map((r) => r.text.replace(` ${tag}`, "")).sort(),
      brainstorms: (await tx.select({ topic: schema.brainstorms.topic }).from(schema.brainstorms).where(eq(schema.brainstorms.brandId, brandId))).map((r) => r.topic),
    }));
    expect(left.ideas).toEqual(["Gift for a new home", "Rainy day comfort", "Sunday reset ritual"]);
    expect(left.brainstorms).not.toContain("all gone");
    expect(left.brainstorms).toEqual(expect.arrayContaining(["young", "old", "old shared"]));
  });
});

describe("token budget", () => {
  const TOOLS = ["start_brainstorm", "save_ideas", "shortlist_idea"];

  it("Claude sees only the three brainstorm tools, and they stay small", async () => {
    const server = createMcpServer({ userId: leoId, clientId: "av_test", clientName: "Test", scopes: ["brand:read", "brand:write"] });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const all = (await client.listTools()).tools;
    expect(all.map((t) => t.name)).not.toContain("share_brainstorm");
    expect(all.map((t) => t.name)).not.toContain("delete_brainstorm");
    const tools = all.filter((t) => TOOLS.includes(t.name));
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    const sizes = Object.fromEntries(tools.map((t) => [t.name, JSON.stringify(t).length]));
    expect(Object.values(sizes).reduce((x, y) => x + y, 0), JSON.stringify(sizes)).toBeLessThanOrEqual(3_500);
    for (const t of tools) expect((t.description ?? "").length, t.name).toBeLessThanOrEqual(200);
    await client.close();
  });

  it("start_brainstorm's reply stays small", async () => {
    expect(JSON.stringify(done(await run("start_brainstorm", { kind: "product" }, leoClaude))).length).toBeLessThanOrEqual(3_000);
  });
});
