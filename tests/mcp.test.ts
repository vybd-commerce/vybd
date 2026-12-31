import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import { personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { createMcpServer } from "@/lib/surfaces/mcp";
import { approvals } from "@/lib/system";

/** P0-10: the MCP surface, driven through a real MCP client. */

const clients: Client[] = [];
let ownerId: string;
let brandId: string;

async function connect(userId: string, scopes: string[]) {
  const server = createMcpServer({ userId, clientId: "av_test", clientName: "Test client", scopes });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  clients.push(client);
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

type Res = Awaited<ReturnType<Client["callTool"]>>;
const texts = (r: Res) => (r.content as { text: string }[]).map((c) => c.text);
const json = <T>(r: Res) => JSON.parse(texts(r).at(-1)!) as T;

async function newUser() {
  const [u] = await db.insert(schema.users).values({ email: `mcp-${randomUUID()}@test.dev` }).returning();
  return u.id;
}

beforeAll(async () => {
  ownerId = await newUser();
  brandId = (await createBrand(ownerId, { name: "Rootwell" })).id;
});

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await sql.end();
});

describe("listing", () => {
  it("a read-only token sees the reads and proposals; a write token also sees the writes", async () => {
    const read = await connect(ownerId, ["brand:read"]);
    expect((await read.listTools()).tools.map((t) => t.name).sort()).toEqual([
      "check_voice",
      "compare_suppliers",
      "find_partners",
      "find_products",
      "find_suppliers",
      "get_belief",
      "get_brand_context",
      "get_brief",
      "get_job",
      "get_knowledge_item",
      "get_product",
      "get_supplier",
      "get_task",
      "get_work",
      "interview_guide",
      "list_beliefs",
      "list_brands",
      "list_businesses",
      "list_drafts",
      "list_insights",
      "list_jobs",
      "list_knowledge",
      "list_lanes",
      "list_price_plans",
      "list_research",
      "list_tasks",
      "list_team",
      "list_work_templates",
      "price_check",
      "propose_brief_edit",
      "recall",
      "review_changes",
      "search_business_memory",
      "search_knowledge",
      "shape_brand",
      "show_brand",
      "start_brainstorm",
      "start_market_snapshot",
      "start_personas",
      "start_research",
      "start_supplier_search",
    ]);
    const write = await connect(ownerId, ["brand:read", "brand:write"]);
    const tools = (await write.listTools()).tools;
    expect(tools.map((t) => t.name)).toContain("create_brand");
    // The app directories ask for a title and honest safety hints on every tool.
    for (const t of tools) {
      expect(t.title, t.name).toBeTruthy();
      expect(t.annotations?.destructiveHint, t.name).toBe(/^(delete_|forget$|remove_lane$)/.test(t.name));
    }
    const update = tools.find((t) => t.name === "update_brief")!;
    expect(update.annotations).toMatchObject({ readOnlyHint: false });
    expect(tools.find((t) => t.name === "get_brief")!.annotations).toMatchObject({ readOnlyHint: true });
    expect(Object.keys(update.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(["fields", "baseVersion", "brandId"]));
  });

  it("a token with no scopes sees nothing", async () => {
    // With no tools the SDK doesn't offer tools/list at all; either way nothing is exposed.
    const tools = await (await connect(ownerId, [])).listTools().then((r) => r.tools, () => []);
    expect(tools).toEqual([]);
  });

  it("the instructions match the token", async () => {
    expect((await connect(ownerId, ["brand:read"])).getInstructions()).toMatch(/read-only/);
    expect((await connect(ownerId, ["brand:read", "brand:write"])).getInstructions()).toMatch(/wait for the owner's approval/);
  });
});

describe("calling", () => {
  it("lists brands and reads the brief, picking the only brand when brandId is left out", async () => {
    const c = await connect(ownerId, ["brand:read"]);
    expect(json<{ id: string; name: string }[]>(await c.callTool({ name: "list_brands", arguments: {} }))).toEqual([
      expect.objectContaining({ id: brandId, name: "Rootwell", role: "owner" }),
    ]);
    const ctxRes = await c.callTool({ name: "get_brand_context", arguments: {} });
    expect(ctxRes.isError).toBeFalsy();
    expect(json<{ brand: { name: string } }>(ctxRes).brand.name).toBe("Rootwell");
  });

  it("an update waits for approval, says so plainly, and lands once the owner approves on the web", async () => {
    const c = await connect(ownerId, ["brand:read", "brand:write"]);
    const res = await c.callTool({ name: "update_brief", arguments: { brandId, fields: { oneLiner: "Self-watering planters" } } });
    expect(res.isError).toBeFalsy();
    expect(texts(res)[0]).toMatch(/^Waiting for approval: nothing has changed yet/);
    const pending = json<{ status: string; approvalId: string }>(res);
    expect(pending.status).toBe("pending_approval");
    expect(json<{ fields: object }>(await c.callTool({ name: "get_brief", arguments: {} })).fields).toEqual({});

    await approvals.decide(pending.approvalId, "approved", personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" }));
    expect(json<{ fields: object; source: string }>(await c.callTool({ name: "get_brief", arguments: {} }))).toMatchObject({
      fields: { oneLiner: "Self-watering planters" },
      source: "mcp",
    });
    const [action] = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.actions));
    expect(action).toMatchObject({ surface: "mcp", actorKind: "agent", actorId: "mcp:av_test", principalId: ownerId });
  });

  it("blocked edits come back as errors that say not to retry", async () => {
    await withBrand({ brandId, userId: ownerId }, (tx) =>
      tx.insert(schema.beliefs).values({ brandId, kind: "rule", text: "Never under $30", check: { type: "price_floor", minCents: 3000 } }),
    );
    const c = await connect(ownerId, ["brand:read", "brand:write"]);
    const res = await c.callTool({ name: "update_brief", arguments: { fields: { price: "$12" } } });
    expect(res.isError).toBe(true);
    expect(texts(res)[0]).toMatch(/Blocked by the brand's rules \(rule:price_floor\).*Don't retry/);
  });

  it("bad input is refused by the protocol before it reaches the brand", async () => {
    const c = await connect(ownerId, ["brand:read"]);
    const res = await c.callTool({ name: "propose_brief_edit", arguments: { fields: { favouriteColour: "green" } } });
    expect(res.isError).toBe(true);
  });
});

describe("brand access", () => {
  it("someone else's brand id gets the same answer as one that doesn't exist", async () => {
    const stranger = await newUser();
    await createBrand(stranger, { name: "Other" });
    const c = await connect(stranger, ["brand:read"]);
    const theirs = await c.callTool({ name: "get_brief", arguments: { brandId } });
    const missing = await c.callTool({ name: "get_brief", arguments: { brandId: randomUUID() } });
    expect(theirs.isError).toBe(true);
    expect(texts(theirs)).toEqual(texts(missing));
  });

  it("with more than one brand, it asks for brandId instead of guessing", async () => {
    const multi = await newUser();
    await createBrand(multi, { name: "One" });
    await createBrand(multi, { name: "Two" });
    const res = await (await connect(multi, ["brand:read"])).callTool({ name: "get_brief", arguments: {} });
    expect(res.isError).toBe(true);
    expect(texts(res)[0]).toMatch(/more than one brand/);
  });

  it("a plain member's edit over MCP still goes to the owner", async () => {
    const member = await newUser();
    await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: member, role: "member" }));
    const res = await (await connect(member, ["brand:read", "brand:write"])).callTool({
      name: "update_brief",
      arguments: { brandId, fields: { goals: "100 orders" } },
    });
    expect(json<{ status: string }>(res).status).toBe("pending_approval");
  });
});
