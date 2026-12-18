import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, ToolOutcome } from "@/lib/contracts";
import { agentCtx, personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { contactDetailsIn, tally, type Finding } from "@/lib/interviews/insights";
import { sweepInterviews } from "@/lib/interviews/store";
import { createMcpServer } from "@/lib/surfaces/mcp";
import { interviewsView } from "@/lib/surfaces/interviews";
import { runner } from "@/lib/system";

/** M4 customer interviews: testing the brief's assumptions, privacy, counting the evidence, and the token budget. */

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
const f = (about: Finding["about"], verdict: Finding["verdict"], evidence = "x"): Finding => ({ about, verdict, evidence });

const BRIEF = { customer: "Renters in their 30s who buy candles monthly", problem: "Candles smell of chemicals", price: "$38 per candle", channels: ["Shopify store"] };

beforeAll(async () => {
  ownerId = await user(`i-owner-${tag}@test.dev`, "Maya");
  brandId = (await createBrand(ownerId, { name: "Interview Co" })).id;
  leoId = await user(`i-leo-${tag}@test.dev`, "Leo");
  await withBrand({ brandId, userId: ownerId }, async (tx) => {
    await tx.insert(schema.members).values({ brandId, userId: leoId, role: "member" });
    await tx.insert(schema.briefVersions).values({ brandId, version: 2, fields: { ...BRIEF, openQuestions: ["Do they gift candles?"] }, source: "user_edit", authorId: ownerId });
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

describe("counting the evidence (no database)", () => {
  it("calls an assumption only with enough evidence, and puts contradictions first", () => {
    const r = tally(
      [
        { who: "a", findings: [f("price", "contradicts", "Pays $20 at Target"), f("problem", "supports")] },
        { who: "b", findings: [f("price", "supports", "Would pay $40"), f("problem", "supports")] },
        { who: "c", findings: [f("price", "contradicts", "$38 is a gift price"), f("problem", "supports"), f("other", "unclear", "Gifts?")] },
      ],
      BRIEF,
    );
    expect(r.note).toBe("Only 3 interviews so far: talk to at least 5 before changing the brief.");
    const by = Object.fromEntries(r.assumptions.map((a) => [a.key, a]));
    expect(Object.keys(by)).toEqual(["customer", "problem", "price", "channels", "other"]);
    expect(by.customer).toMatchObject({ standing: "untested", statement: BRIEF.customer, supports: 0 });
    expect(by.channels.statement).toBe("Shopify store");
    expect(by.problem).toMatchObject({ standing: "holding up", supports: 3 });
    expect(by.price).toMatchObject({ standing: "in doubt", supports: 1, contradicts: 2 });
    expect(by.price.evidence.map((e) => e.verdict)).toEqual(["contradicts", "contradicts", "supports"]);
    expect(by.other).toMatchObject({ statement: null, standing: "mixed", unclear: 1 });
  });

  it("spots contact details but not prices or dates", () => {
    expect(contactDetailsIn("reach me at jo@mail.com")).toEqual(["an email address"]);
    expect(contactDetailsIn("call +1 (512) 555-0134")).toEqual(["a phone number"]);
    expect(contactDetailsIn("On 2026-12-18 she paid $1,200 for 30 candles")).toEqual([]);
  });
});

describe("interview tools", () => {
  it("interview_guide gives the method, the brief's assumptions and its open questions", async () => {
    const g = done<{ method: string; assumptions: { key: string }[]; openQuestions: string[]; interviewsSoFar: number }>(await run("interview_guide", {}, leoClaude));
    expect(g.method).toMatch(/Ask about what people did/);
    expect(g.assumptions.map((a) => a.key)).toEqual(["customer", "problem", "price", "channels"]);
    expect(g).toMatchObject({ openQuestions: ["Do they gift candles?"], interviewsSoFar: 0 });
  });

  it("log_interview keeps it private, even from the owner, and refuses contact details", async () => {
    const input = { who: "candle buyer, 30s, rents", heldOn: "2026-12-17", quotes: ["I buy whatever's on sale"], findings: [f("price", "contradicts", "Pays $15 on sale")] };
    expect(await run("log_interview", { ...input, notes: "Her number is 512 555 0134" }, leoClaude)).toMatchObject({ status: "failed", error: expect.stringContaining("phone number") });
    const { interviewId } = done<{ interviewId: string }>(await run("log_interview", input, leoClaude));
    const [row] = await withBrand({ brandId, userId: leoId }, (tx) => tx.select().from(schema.actions).where(eq(schema.actions.tool, "log_interview")).limit(1));
    expect(JSON.stringify(row.input ?? null)).not.toContain("on sale");

    expect((await interviewsView(owner)).insights.interviews).toBe(0);
    expect(done<{ interviews: number }>(await run("list_insights", {}, ownerClaude)).interviews).toBe(0);
    // Only Leo shares it, and only on the web.
    expect((await run("share_interview", { interviewId, shared: true }, leoClaude)).status).not.toBe("done");
    expect(await run("share_interview", { interviewId, shared: true }, owner)).toMatchObject({ status: "failed" });
    done(await run("share_interview", { interviewId, shared: true }, leo));
    const view = await interviewsView(owner);
    expect(view.shared).toHaveLength(1);
    expect(view.shared[0]).toMatchObject({ by: "Leo", who: "candle buyer, 30s, rents" });
    expect(view.insights.assumptions.find((a) => a.key === "price")).toMatchObject({ contradicts: 1, standing: "mixed" });
  });

  it("list_insights counts the interviews the person can see", async () => {
    done(await run("log_interview", { who: "gift buyer, 40s", findings: [f("price", "contradicts", "Wouldn't pay over $25"), f("problem", "supports", "Hates the smell")] }, ownerClaude));
    const mine = done<{ interviews: number; assumptions: { about: string; contradicts: number; standing: string }[] }>(await run("list_insights", {}, ownerClaude));
    expect(mine.interviews).toBe(2);
    expect(mine.assumptions.find((a) => a.about === "price")).toMatchObject({ contradicts: 2, standing: "in doubt" });
    expect(done<{ interviews: number }>(await run("list_insights", { mineOnly: true }, ownerClaude)).interviews).toBe(1);
    expect(done<{ interviews: number }>(await run("list_insights", {}, leoClaude)).interviews).toBe(1);
  });

  it("the worker deletes unshared interviews left 60 days, never shared ones", async () => {
    const old = new Date(Date.now() - 61 * 86_400_000);
    for (const userId of [leoId, ownerId]) {
      await withBrand({ brandId, userId }, (tx) => tx.update(schema.interviews).set({ updatedAt: old }).where(eq(schema.interviews.userId, userId)));
    }
    expect((await sweepInterviews()).find((r) => r.brandId === brandId)).toEqual({ brandId, removed: 1 });
    expect((await interviewsView(leo)).mine).toHaveLength(1);
  });
});

describe("token budget", () => {
  const TOOLS = ["interview_guide", "log_interview", "list_insights"];

  it("the interview tools stay small", async () => {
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
