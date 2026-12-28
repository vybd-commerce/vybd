import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import { withBrand } from "@/lib/core/tenant";
import { createBrand, listBrands, listBusinesses } from "@/lib/identity/brands";
import { offeredScopes, showsCardButtons } from "@/lib/identity/oauth";
import { CARD_HTML, CARD_TOKEN_TTL_S, CARD_URIS, signPress, verifyPress } from "@/lib/surfaces/cards";
import { createMcpServer } from "@/lib/surfaces/mcp";

/** The cards in Claude and ChatGPT: what they show, and that only a person's press on one can approve. */

const ALL = ["brand:read", "brand:write", "brand:approve"];
const clients: Client[] = [];
let ownerId: string;
let memberId: string;
let brandId: string;

async function connect(userId: string, opts: { scopes?: string[]; cardButtons?: boolean; clientId?: string } = {}) {
  const server = createMcpServer({ userId, clientId: opts.clientId ?? "app1", clientName: "Claude", scopes: opts.scopes ?? ALL, cardButtons: opts.cardButtons ?? true });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  clients.push(client);
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}
type Res = Awaited<ReturnType<Client["callTool"]>>;
const said = (r: Res) => (r.content as { text: string }[]).map((c) => c.text).join("\n");
type View = { total: number; items: { id: string; token: string | null; title: string; lines: { label: string; from: string | null; to: string | null }[]; picks: { n: number }[] }[]; invite: { token: string | null } | null; next: { label: string } };
const view = (r: Res) => r._meta!["vybd/view"] as View;
const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name);
const newUser = async () => (await db.insert(schema.users).values({ email: `cards-${randomUUID()}@test.dev` }).returning())[0].id;
const brief = async () => JSON.parse(said(await (await connect(ownerId)).callTool({ name: "get_brief", arguments: { brandId } }))).fields;

async function propose(userId: string, fields: Record<string, string>) {
  const r = await (await connect(userId)).callTool({ name: "update_brief", arguments: { brandId, fields } });
  return JSON.parse((r.content as { text: string }[]).at(-1)!.text).approvalId as string;
}
const itemFor = async (c: Client, id: string) => view(await c.callTool({ name: "review_changes", arguments: { brandId } })).items.find((i) => i.id === id)!;

beforeAll(async () => {
  ownerId = await newUser();
  memberId = await newUser();
  brandId = (await createBrand(ownerId, { name: "Rootwell" })).id;
  await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: memberId, role: "member" }));
});
afterAll(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await sql.end();
});

describe("without the database", () => {
  it("knows Claude and ChatGPT by where their sign-in codes go, not by name", () => {
    expect(showsCardButtons(["https://claude.ai/api/mcp/auth_callback"])).toBe(true);
    expect(showsCardButtons(["https://chatgpt.com/connector_platform_oauth_redirect"])).toBe(true);
    expect(showsCardButtons(["https://chatgpt.com/connector/oauth/abc_123-x"])).toBe(true);
    for (const uris of [
      [],
      ["http://localhost:3118/callback"],
      ["https://claude.ai/api/mcp/auth_callback", "http://localhost/callback"],
      ["https://claude.ai.evil.dev/api/mcp/auth_callback"],
      ["https://claude.ai/other"],
      ["https://chatgpt.com/connector/oauth/a/../../x"],
    ])
      expect(showsCardButtons(uris), uris.join()).toBe(false);
  });

  it("offers the approve permission only to those apps", () => {
    const claude = { redirectUris: ["https://claude.ai/api/mcp/auth_callback"] };
    const cli = { redirectUris: ["http://localhost/callback"] };
    expect(offeredScopes(claude, ALL.join(" "))).toEqual(ALL);
    expect(offeredScopes(cli, ALL.join(" "))).toEqual(["brand:read", "brand:write"]);
    expect(offeredScopes(cli, "brand:approve")).toEqual(["brand:read"]);
  });

  it("a press is good only for its own act, person and app, unaltered, and for a while", () => {
    const press = { act: "decide" as const, subject: "a", brandId: "b", userId: "u", clientId: "c" };
    const token = signPress(press);
    const who = { act: "decide" as const, userId: "u", clientId: "c" };
    expect(verifyPress(token, who)).toEqual(press);
    expect(verifyPress(token, { ...who, userId: "x" })).toBe("invalid");
    expect(verifyPress(token, { ...who, clientId: "x" })).toBe("invalid");
    expect(verifyPress(token, { ...who, act: "invite" })).toBe("invalid");
    const forged = Buffer.from(JSON.stringify({ ...press, subject: "z", exp: 9e9 })).toString("base64url");
    for (const bad of ["", "x", `${forged}.${token.split(".")[1]}`, `${token}.x`]) expect(verifyPress(bad, who)).toBe("invalid");
    expect(verifyPress(token, who, Date.now() + (CARD_TOKEN_TTL_S + 5) * 1000)).toBe("expired");
  });

  it("the card is one page that loads nothing and never writes brand text as HTML", () => {
    expect(CARD_HTML).not.toMatch(/https?:\/\/|innerHTML|insertAdjacentHTML|document\.write/);
    const script = CARD_HTML.match(/<script>([\s\S]*)<\/script>/)![1];
    expect(() => new Function(script)).not.toThrow();
  });
});

describe("what's offered", () => {
  it("links the two cards, and marks the button tools as hidden from the model", async () => {
    const c = await connect(ownerId);
    const tools = (await c.listTools()).tools;
    expect(tools.find((t) => t.name === "show_brand")!._meta).toMatchObject({ ui: { resourceUri: CARD_URIS.brand } });
    expect(tools.find((t) => t.name === "review_changes")!._meta).toMatchObject({ ui: { resourceUri: CARD_URIS.review } });
    for (const n of ["decide_approval", "card_invite"]) expect(tools.find((t) => t.name === n)!._meta).toMatchObject({ ui: { visibility: ["app"] } });
    const res = await c.readResource({ uri: CARD_URIS.review });
    expect(res.contents[0]).toMatchObject({ mimeType: "text/html;profile=mcp-app", text: CARD_HTML });
  });

  it("gives no buttons to other apps, or without the permission", async () => {
    const id = await propose(ownerId, { goals: "Launch" });
    for (const opts of [{ cardButtons: false }, { scopes: ["brand:read", "brand:write"] }]) {
      const c = await connect(ownerId, opts);
      expect(await names(c)).not.toContain("decide_approval");
      expect((await itemFor(c, id)).token).toBeNull();
    }
  });
});

describe("approving on the card", () => {
  it("shows before and after, keeps the token out of the conversation, and saves on the owner's press", async () => {
    const id = await propose(memberId, { oneLiner: "Self-watering planters" });
    const c = await connect(ownerId);
    const res = await c.callTool({ name: "review_changes", arguments: { brandId } });
    const item = view(res).items.find((i) => i.id === id)!;
    expect(item.lines).toEqual([{ label: "One-liner", from: null, to: "Self-watering planters" }]);
    expect(said(res)).not.toContain(item.token!);
    expect(res.structuredContent).toBeUndefined();
    const done = await c.callTool({ name: "decide_approval", arguments: { token: item.token!, decision: "approved" } });
    expect(said(done)).toBe("Approved and saved.");
    expect(view(done).items.map((i) => i.id)).not.toContain(id);
    expect(await brief()).toMatchObject({ oneLiner: "Self-watering planters" });

    // Pressed twice: the same answer, and it can't be turned around.
    expect((await c.callTool({ name: "decide_approval", arguments: { token: item.token!, decision: "approved" } })).isError).toBeFalsy();
    expect(said(await c.callTool({ name: "decide_approval", arguments: { token: item.token!, decision: "rejected" } }))).toMatch(/already approved/);
  });

  it("rejecting changes nothing", async () => {
    const id = await propose(memberId, { price: "$99" });
    const c = await connect(ownerId);
    const { token } = await itemFor(c, id);
    expect(said(await c.callTool({ name: "decide_approval", arguments: { token: token!, decision: "rejected" } }))).toMatch(/Nothing changed/);
    expect(await brief()).not.toHaveProperty("price");
  });

  it("refuses the approval id, a made-up or old token, another app's or person's, and a member's", async () => {
    const id = await propose(memberId, { problem: "Plants die" });
    const c = await connect(ownerId);
    const { token } = await itemFor(c, id);
    const mine = { act: "decide" as const, subject: id, brandId, userId: ownerId, clientId: "app1" };
    const attempts: [Client, string][] = [
      [c, id],
      [c, token!.slice(0, -4) + "AAAA"],
      [c, signPress(mine, Date.now() - (CARD_TOKEN_TTL_S + 5) * 1000)],
      [c, signPress({ ...mine, act: "invite" })],
      [await connect(ownerId, { clientId: "app2" }), token!],
      [await connect(memberId), token!],
      // Even a genuine press by a member fails: the owner's role is checked when it's decided.
      [await connect(memberId), signPress({ ...mine, userId: memberId })],
    ];
    for (const [client, t] of attempts) expect((await client.callTool({ name: "decide_approval", arguments: { token: t, decision: "approved" } })).isError).toBe(true);
    expect((await itemFor(await connect(memberId), id)).token).toBeNull();
    expect(await brief()).not.toHaveProperty("problem");
  });

  it("approves part of a batch", async () => {
    const c = await connect(ownerId);
    const items = ["Alpha", "Beta", "Gamma"].map((title) => ({ title, text: `${title} is a decision we made.` }));
    const r = await c.callTool({ name: "add_knowledge", arguments: { brandId, items } });
    const { approvalId } = JSON.parse((r.content as { text: string }[]).at(-1)!.text);
    const item = await itemFor(c, approvalId);
    expect(item.picks).toHaveLength(3);
    expect(said(await c.callTool({ name: "decide_approval", arguments: { token: item.token!, decision: "approved", only: [0, 2] } }))).toBe("Approved and saved.");
    const rows = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select({ title: schema.knowledgeItems.title }).from(schema.knowledgeItems));
    expect(rows.map((x) => x.title).sort()).toEqual(["Alpha", "Gamma"]);
  });
});

describe("the brand card", () => {
  it("the owner's Invite gives one lasting link, on the card only; a member has no Invite", async () => {
    const c = await connect(ownerId);
    const { invite } = view(await c.callTool({ name: "show_brand", arguments: { brandId } }));
    const get = async () => c.callTool({ name: "card_invite", arguments: { token: invite!.token! } });
    const first = await get();
    const url = first._meta!["vybd/invite"] as string;
    expect(url).toMatch(/\/invite\/[\w-]{43}$/);
    expect(said(first)).not.toContain(url);
    expect((await get())._meta!["vybd/invite"]).toBe(url);
    expect(view(await (await connect(memberId)).callTool({ name: "show_brand", arguments: { brandId } })).invite).toBeNull();
    expect((await c.callTool({ name: "card_invite", arguments: { token: "x" } })).isError).toBe(true);
  });

  it("isn't shown to someone outside the team", async () => {
    const c = await connect(await newUser());
    for (const name of ["show_brand", "review_changes"]) {
      const r = await c.callTool({ name, arguments: { brandId } });
      expect(r.isError).toBe(true);
      expect(r._meta?.["vybd/view"]).toBeUndefined();
    }
  });
});

describe("starting a brand in the chat", () => {
  it("creates it once, makes the person its owner and returns the interview", async () => {
    const id = await newUser();
    const c = await connect(id);
    const first = JSON.parse(said(await c.callTool({ name: "create_brand", arguments: { name: "Sprout" } })));
    expect(first).toMatchObject({ name: "Sprout", alreadyExisted: false, next: expect.stringMatching(/one question at a time/) });
    expect(JSON.parse(said(await c.callTool({ name: "create_brand", arguments: { name: "sprout" } })))).toMatchObject({ brandId: first.brandId, alreadyExisted: true });
    expect(await listBrands(id)).toEqual([expect.objectContaining({ name: "Sprout", role: "owner" })]);
    // The same connection can use it straight away.
    expect(said(await c.callTool({ name: "show_brand", arguments: {} }))).toMatch(/^Sprout/);
    expect(await names(await connect(id, { scopes: ["brand:read"] }))).not.toContain("create_brand");
  });

  it("adds a brand to a business the person runs, and refuses one they don't", async () => {
    const id = await newUser();
    const c = await connect(id);
    const first = JSON.parse(said(await c.callTool({ name: "create_brand", arguments: { name: "Harbor Coffee" } })));
    const [biz] = JSON.parse(said(await c.callTool({ name: "list_businesses", arguments: {} })));
    expect(biz).toMatchObject({ name: "Harbor Coffee", role: "owner", brands: [expect.objectContaining({ id: first.brandId })] });
    const second = JSON.parse(said(await c.callTool({ name: "create_brand", arguments: { name: "Harbor Roastery", businessId: biz.id } })));
    expect((await listBusinesses(id))[0].brands.map((b) => b.id)).toEqual([first.brandId, second.brandId]);

    const stranger = await connect(await newUser());
    const refused = await stranger.callTool({ name: "create_brand", arguments: { name: "Sneaky", businessId: biz.id } });
    expect(refused.isError).toBe(true);
    expect(said(refused)).toMatch(/can't add brands to that business/);
  });
});
