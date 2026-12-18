import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, ToolOutcome } from "@/lib/contracts";
import { agentCtx, personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import type { PageResult } from "@/lib/research/fetch-page";
import { createMcpServer } from "@/lib/surfaces/mcp";
import { personasView } from "@/lib/surfaces/personas";
import { runner } from "@/lib/system";

/** M4 audience personas: quotes checked where they came from, private until shared, and the token budget. */

const REVIEW = "https://reviews.example/candles";
const PAGES = new Map<string, PageResult>([[REVIEW, { ok: true, url: REVIEW, text: "5 stars. Finally a candle that doesn't give me a headache, and the label is honest." }]]);
vi.mock("@/lib/research/fetch-page", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/research/fetch-page")>();
  return { ...real, fetchPage: vi.fn(async (url: string) => PAGES.get(url) ?? { ok: false, url, reason: "the page couldn't be loaded" }) };
});

let brandId: string;
let ownerId: string;
let leoId: string;
let owner: Ctx;
let leo: Ctx;
let leoClaude: Ctx;
const tag = randomUUID().slice(0, 8);

const run = (tool: string, input: unknown, ctx: Ctx) => runner.run(tool, input, ctx, { idempotencyKey: randomUUID() });
const done = <T = Record<string, unknown>>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};
const user = async (email: string, name: string) => (await db.insert(schema.users).values({ email, name }).returning())[0].id;

const PERSONA = {
  name: "The label reader",
  summary: "Rents, buys a candle most months, reads every label.",
  goals: ["A candle she doesn't have to research"],
  frustrations: ["Headaches from cheap candles"],
  pays: "$15 to $25",
};

beforeAll(async () => {
  ownerId = await user(`pe-owner-${tag}@test.dev`, "Maya");
  brandId = (await createBrand(ownerId, { name: "Persona Co" })).id;
  leoId = await user(`pe-leo-${tag}@test.dev`, "Leo");
  await withBrand({ brandId, userId: ownerId }, async (tx) => {
    await tx.insert(schema.members).values({ brandId, userId: leoId, role: "member" });
    await tx.insert(schema.briefVersions).values({ brandId, version: 2, fields: { customer: "Renters who buy candles monthly" }, source: "user_edit", authorId: ownerId });
    // The owner's private interview: Leo's Claude can't quote it.
    await tx.insert(schema.interviews).values({ brandId, userId: ownerId, who: "owner's buyer", quotes: ["I only buy candles as gifts."] });
  });
  await withBrand({ brandId, userId: leoId }, (tx) =>
    tx.insert(schema.interviews).values({ brandId, userId: leoId, who: "label reader, 20s", quotes: ["If it says fragrance and nothing else, it goes back."] }),
  );
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  leo = personCtx({ brandId, userId: leoId, role: "member", surface: "web" });
  leoClaude = agentCtx(personCtx({ brandId, userId: leoId, role: "member", surface: "mcp", scopes: ["brand:read", "brand:write"] }), `mcp:client-${tag}`);
});

afterAll(async () => {
  await sql.end();
});

describe("persona tools", () => {
  it("start_personas gives the method, the brief's customer and only the quotes the person can see", async () => {
    const s = done<{ method: string; brief: Record<string, unknown>; interviewQuotes: { who: string; quote: string }[] }>(await run("start_personas", {}, leoClaude));
    expect(s.method).toMatch(/refuses the persona/);
    expect(s.brief).toEqual({ customer: "Renters who buy candles monthly" });
    expect(s.interviewQuotes).toEqual([{ who: "label reader, 20s", quote: "If it says fragrance and nothing else, it goes back." }]);
  });

  it("refuses a persona with a quote that isn't where it says, and saves nothing", async () => {
    const bad = await run(
      "save_persona",
      {
        ...PERSONA,
        quotes: [
          { text: "I only buy candles as gifts.", source: "interview" },
          { text: "Best candle ever", source: REVIEW },
          { text: "anything", source: "https://gone.example/x" },
        ],
      },
      leoClaude,
    );
    expect(bad).toMatchObject({ status: "denied", reason: "invalid_input" });
    const message = (bad as { message: string }).message;
    expect(message).toContain('"I only buy candles as gifts.": not in any interview you can see');
    expect(message).toContain('"Best candle ever": the quote isn\'t on the page');
    expect(message).toContain("couldn't be loaded");
    expect((await personasView(leo)).mine).toEqual([]);
  });

  it("saves a grounded persona privately; only its author shares it, on the web", async () => {
    const out = done<{ personaId: string; quotes: number }>(
      await run(
        "save_persona",
        {
          ...PERSONA,
          quotes: [
            { text: "if it says fragrance and nothing else it goes back", source: "interview" },
            { text: "Finally a candle that doesn't give me a headache", source: REVIEW },
          ],
        },
        leoClaude,
      ),
    );
    expect(out.quotes).toBe(2);
    const [p] = (await personasView(leo)).mine;
    expect(p.quotes).toEqual([
      { text: "if it says fragrance and nothing else it goes back", source: "interview", who: "label reader, 20s" },
      { text: "Finally a candle that doesn't give me a headache", source: "review", url: REVIEW },
    ]);
    expect((await personasView(owner)).shared).toEqual([]);
    expect((await run("share_persona", { personaId: out.personaId, shared: true }, leoClaude)).status).not.toBe("done");
    expect(await run("share_persona", { personaId: out.personaId, shared: true }, owner)).toMatchObject({ status: "failed" });
    done(await run("share_persona", { personaId: out.personaId, shared: true }, leo));
    expect((await personasView(owner)).shared[0]).toMatchObject({ name: "The label reader", by: "Leo" });

    // Revising keeps it one persona; start_personas with its id gives it in full.
    done(await run("save_persona", { personaId: out.personaId, ...PERSONA, summary: "Reads every label." }, leoClaude));
    const full = done<{ persona: { summary: string; quotes: unknown[] } }>(await run("start_personas", { personaId: out.personaId }, leoClaude)).persona;
    expect(full).toMatchObject({ summary: "Reads every label.", quotes: [] });
  });
});

describe("token budget", () => {
  const TOOLS = ["start_personas", "save_persona"];

  it("the persona tools stay small", async () => {
    const server = createMcpServer({ userId: leoId, clientId: "av_test", clientName: "Test", scopes: ["brand:read", "brand:write"] });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const tools = (await client.listTools()).tools.filter((t) => TOOLS.includes(t.name));
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    const sizes = Object.fromEntries(tools.map((t) => [t.name, JSON.stringify(t).length]));
    expect(Object.values(sizes).reduce((x, y) => x + y, 0), JSON.stringify(sizes)).toBeLessThanOrEqual(4_000);
    for (const t of tools) expect((t.description ?? "").length, t.name).toBeLessThanOrEqual(200);
    await client.close();
  });
});
