import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, ToolOutcome } from "@/lib/contracts";
import { agentCtx, personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { compareCandidates } from "@/lib/sourcing/compare";
import { composeRfq } from "@/lib/sourcing/rfq";
import { copyView } from "@/lib/surfaces/copy";
import { createMcpServer } from "@/lib/surfaces/mcp";
import { runner } from "@/lib/system";

/** M4 supplier sourcing: comparing candidates, requests for quote, restricted supplier records, and the token budget. */

let brandId: string;
let ownerId: string;
let leoId: string;
let owner: Ctx;
let leoClaude: Ctx;
let ownerClaude: Ctx;
const tag = randomUUID().slice(0, 8);

const run = (tool: string, input: unknown, ctx: Ctx) => runner.run(tool, input, ctx, { idempotencyKey: randomUUID() });
const done = <T = Record<string, unknown>>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};
const user = async (email: string, name: string) => (await db.insert(schema.users).values({ email, name }).returning())[0].id;
type Ranked = { name: string; firstOrderCash?: number; problems: string[]; flags: string[]; missing: string[] }[];

const CANDIDATES = [
  { name: "Jarworks", website: "https://jarworks.example", location: "Ohio", unitPrice: 1.2, minOrderQuantity: 2000, leadTimeDays: 30, sampleCost: 25 },
  { name: "Lumen Glass", website: "https://lumen.example", location: "Portugal", unitPrice: 0.9, currency: "EUR", minOrderQuantity: 500, leadTimeDays: 45 },
  { name: "Acme Plastics", unitPrice: 0.3, minOrderQuantity: 10000 },
];

beforeAll(async () => {
  ownerId = await user(`s-owner-${tag}@test.dev`, "Maya");
  brandId = (await createBrand(ownerId, { name: "Sourcing Co" })).id;
  leoId = await user(`s-leo-${tag}@test.dev`, "Leo");
  await withBrand({ brandId, userId: ownerId }, async (tx) => {
    await tx.insert(schema.members).values({ brandId, userId: leoId, role: "member" });
    await tx.insert(schema.beliefs).values({ brandId, kind: "rule", text: "No work with Acme Plastics", check: { type: "banned_supplier", names: ["Acme Plastics"] } });
    await tx.insert(schema.suppliers).values({ brandId, name: "Jarworks", location: "Ohio", minOrderQuantity: 2000, leadTimeDays: 30, createdBy: ownerId });
    await tx.insert(schema.products).values({ brandId, title: "Soy candle", handle: `soy-${tag}`, createdBy: ownerId });
  });
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  const mcp = (userId: string, role: "owner" | "member") => agentCtx(personCtx({ brandId, userId, role, surface: "mcp", scopes: ["brand:read", "brand:write"] }), `mcp:client-${tag}`);
  leoClaude = mcp(leoId, "member");
  ownerClaude = mcp(ownerId, "owner");
});

afterAll(async () => {
  await sql.end();
});

describe("comparing and requests for quote (no database)", () => {
  it("keeps banned suppliers out, checks targets, works out first-order cash and lists what to ask", () => {
    const ranked = compareCandidates(CANDIDATES, { targetUnits: 1000, targetUnitCost: 1, maxLeadTimeDays: 40 }, { bannedSuppliers: ["Acme Plastics"], knownSuppliers: ["jarworks"] });
    expect(ranked.map((r) => r.name)).toEqual(["Lumen Glass", "Jarworks", "Acme Plastics"]);
    expect(ranked[0]).toEqual({
      name: "Lumen Glass",
      firstOrderCash: 450,
      problems: [],
      flags: ["Prices in EUR: convert before comparing", "45-day lead time is longer than the 40 days you have"],
      missing: ["samples"],
    });
    expect(ranked[1].flags).toEqual(["Already in the brand's supplier records", "Unit price 1.2 is over the 1 target", "Minimum order 2,000 is over the 1,000 you want to start with"]);
    expect(ranked[2]).toMatchObject({ problems: ["Acme Plastics is on the brand's banned supplier list"], missing: ["lead time", "samples", "website"] });
  });

  it("composes a plain request for quote with the standard questions", () => {
    const rfq = composeRfq({ brand: "Rootwell", sender: "Leo", supplier: "Lumen Glass", need: "8 oz amber jars", specs: ["Amber glass", "70 mm opening"], quantities: [500, 1000], targetUnitCost: 0.9, neededBy: "by 1 May" });
    expect(rfq.title).toBe("Request for quote: 8 oz amber jars");
    expect(rfq.body).toContain("I'm Leo from Rootwell.");
    expect(rfq.body).toContain("- 70 mm opening");
    expect(rfq.body).toContain("Quantities to price: 500, 1,000 units.");
    expect(rfq.body).toContain("Our target is around $0.90 per unit.");
    expect(rfq.body).toMatch(/7\. Certifications or test reports/);
  });
});

describe("sourcing tools", () => {
  it("start_supplier_search shows the brand's own suppliers only to the owner and admins", async () => {
    const member = done<{ method: string; products: string[]; banned: string[]; current?: unknown }>(await run("start_supplier_search", {}, leoClaude));
    expect(member).toMatchObject({ products: ["Soy candle"], banned: ["Acme Plastics"] });
    expect(member.method).toMatch(/never contacts suppliers/);
    expect(member.current).toBeUndefined();
    expect(done<{ current: unknown[] }>(await run("start_supplier_search", {}, ownerClaude)).current).toEqual([{ name: "Jarworks", location: "Ohio", minOrderQuantity: 2000, leadTimeDays: 30 }]);
  });

  it("compare_suppliers tells only the owner's Claude which candidates the brand already uses", async () => {
    const input = { targetUnits: 1000, candidates: CANDIDATES };
    const forLeo = done<{ ranked: Ranked }>(await run("compare_suppliers", input, leoClaude)).ranked;
    expect(forLeo.find((r) => r.name === "Jarworks")!.flags).not.toContain("Already in the brand's supplier records");
    expect(forLeo.find((r) => r.name === "Acme Plastics")!.problems).toHaveLength(1);
    const forMaya = done<{ ranked: Ranked }>(await run("compare_suppliers", input, ownerClaude)).ranked;
    expect(forMaya.find((r) => r.name === "Jarworks")!.flags).toContain("Already in the brand's supplier records");
  });

  it("draft_rfq saves a private request for quote; its costs aren't checked like selling prices", async () => {
    const out = done<{ draftId: string; title: string; body: string }>(
      await run("draft_rfq", { supplier: "Lumen Glass", need: "8 oz amber jars", quantities: [500], targetUnitCost: 0.9 }, leoClaude),
    );
    expect(out.body).toContain("I'm Leo from Sourcing Co.");
    const draft = done<{ draft: { channel: string; passed: boolean; flags: string[] } }>(await run("list_drafts", { draftId: out.draftId }, leoClaude)).draft;
    expect(draft).toMatchObject({ channel: "rfq", passed: true, flags: [] });
    expect((await copyView(owner)).shared).toEqual([]);
  });

  it("won't write to a banned supplier: the brand's hard rule blocks it, whatever the case", async () => {
    expect(await run("draft_rfq", { supplier: "acme plastics", need: "jars", quantities: [500] }, leoClaude)).toMatchObject({
      status: "blocked",
      reasons: [expect.stringContaining("banned supplier list"), expect.anything()],
    });
  });
});

describe("token budget", () => {
  const TOOLS = ["start_supplier_search", "compare_suppliers", "draft_rfq"];

  it("the sourcing tools stay small", async () => {
    const server = createMcpServer({ userId: leoId, clientId: "av_test", clientName: "Test", scopes: ["brand:read", "brand:write"] });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const tools = (await client.listTools()).tools.filter((t) => TOOLS.includes(t.name));
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    const sizes = Object.fromEntries(tools.map((t) => [t.name, JSON.stringify(t).length]));
    expect(Object.values(sizes).reduce((x, y) => x + y, 0), JSON.stringify(sizes)).toBeLessThanOrEqual(5_000);
    for (const t of tools) expect((t.description ?? "").length, t.name).toBeLessThanOrEqual(200);
    await client.close();
  });
});
