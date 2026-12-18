import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, ToolOutcome } from "@/lib/contracts";
import { agentCtx, personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import type { PageResult } from "@/lib/research/fetch-page";
import { checkClaims, normalize, numbersOf, quoteOnPage } from "@/lib/research/checks";
import { createMcpServer } from "@/lib/surfaces/mcp";
import { approvalsView } from "@/lib/surfaces/web";
import { competitorsView, researchCardOf } from "@/lib/surfaces/research";
import { recordReview } from "@/lib/research/review";
import { sweepResearchClaims } from "@/lib/research/store";
import { approvals, runner } from "@/lib/system";

/** M4 research: private claims, server-side checks, owner approval claim by claim, and the token budget. */

// Pages are served from this map instead of the web; the real fetcher's address checks are tested on their own below.
const PAGES = new Map<string, PageResult>();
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
/** Leo's first four claims, saved in "research tools". */
let ids: string[];

const run = (tool: string, input: unknown, ctx: Ctx) => runner.run(tool, input, ctx, { idempotencyKey: randomUUID() });
const done = <T = Record<string, unknown>>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};
const user = async (email: string, name: string) => (await db.insert(schema.users).values({ email, name }).returning())[0].id;
const page = (url: string, text: string) => PAGES.set(url, { ok: true, url, text });

beforeAll(async () => {
  ownerId = await user(`r-owner-${tag}@test.dev`, "Maya");
  brandId = (await createBrand(ownerId, { name: "Research Co" })).id;
  leoId = await user(`r-leo-${tag}@test.dev`, "Leo");
  await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: leoId, role: "member" }));
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  leo = personCtx({ brandId, userId: leoId, role: "member", surface: "web" });
  leoClaude = agentCtx(personCtx({ brandId, userId: leoId, role: "member", surface: "mcp", scopes: ["brand:read", "brand:write"] }), `mcp:client-${tag}`);

  page("https://boysmells.example/candles", "Shop candles. Kush 8.5 oz candle — $36.00. Free shipping over $50. Made in LA.");
  page("https://reviews.example/boy-smells", "Reviewers say: the Kush 8.5 oz candle sells for $36. Some say the scent fades after a week.");
  page("https://otherbrand.example/", "Otherbrand: hand-poured soy candles sold only on Etsy.");
});

afterAll(async () => {
  await sql.end();
});

describe("checks (no database)", () => {
  it("matches quotes whatever the punctuation, spacing and curly quotes", () => {
    expect(quoteOnPage("Kush 8.5 oz candle — $36.00.", "kush 8.5 oz candle - $36.00")).toBe(true);
    expect(quoteOnPage("It’s “great”", "it's \"great\"")).toBe(true);
    expect(quoteOnPage("Kush 8.5 oz candle — $36.00.", "Kush 8.5 oz candle — $38.00")).toBe(false);
    expect(quoteOnPage("anything", "   ")).toBe(false);
    expect(normalize("1,200 units")).toBe(" 1200 units ");
    expect(numbersOf("8 oz for $36.00")).toEqual(["36", "8"]);
  });

  it("fails what can't be backed, is out of date or is already known; flags clashes and single sources", () => {
    const pages = new Map<string, PageResult>([
      ["https://a.example/p", { ok: true, url: "", text: "The 8 oz candle costs $36." }],
      ["https://b.example/p", { ok: true, url: "", text: "Their 8 oz candle costs $36 on Amazon." }],
      ["https://c.example/p", { ok: false, url: "", reason: "the site blocks our checker (403)", blocked: true }],
      ["https://d.example/gone", { ok: false, url: "", reason: "the page wasn't found (404)" }],
    ]);
    const base = { subject: "Boy Smells", sourceDate: null };
    const results = checkClaims(
      [
        { ...base, id: "1", field: "price", claim: "8 oz candle: $36", sourceUrl: "https://a.example/p", quote: "8 oz candle costs $36" },
        { ...base, id: "2", field: "price", claim: "8 oz candle is $36", sourceUrl: "https://b.example/p", quote: "8 oz candle costs $36" },
        { ...base, id: "3", field: "positioning", claim: "Gender-neutral", sourceUrl: "https://c.example/p", quote: "for everyone" },
        { ...base, id: "3b", field: "positioning", claim: "Hand poured", sourceUrl: "https://d.example/gone", quote: "hand poured" },
        { ...base, id: "4", field: "positioning", claim: "Made in LA", sourceUrl: null, quote: null },
        { ...base, id: "5", field: "price", claim: "8 oz candle: $36", sourceUrl: "https://a.example/p", quote: "8 oz candle costs $36", sourceDate: "2020-01-01" },
        { ...base, id: "6", field: "channel", claim: "Sells on Amazon", sourceUrl: "https://b.example/p", quote: "on Amazon" },
      ],
      pages,
      [
        { subject: "boy smells", field: "price", claim: "8 oz candle: $32" },
        { subject: "Boy Smells", field: "channel", claim: "Sells on Amazon" },
      ],
    );
    expect(results.get("1")).toMatchObject({ passed: true, quoteFound: true, sources: 2, needsSecondLook: true, clashesWith: ["8 oz candle: $32"] });
    // A site that blocks the checker says nothing about the claim; a missing page does.
    expect(results.get("3")!.problems[0]).toMatch(/^Couldn't check it: the site blocks our checker \(403\)\. The claim may well be right/);
    expect(results.get("3b")!.problems[0]).toMatch(/^Couldn't check the source: the page wasn't found \(404\)\. Check the link/);
    expect(results.get("4")!.problems[0]).toMatch(/No source link/);
    expect(results.get("5")!.problems.join()).toMatch(/Out of date/);
    expect(results.get("6")!.problems.join()).toMatch(/Already in the brain/);
  });
});

describe("the page fetcher", () => {
  it("refuses private addresses and non-web links before connecting", async () => {
    const real = await vi.importActual<typeof import("@/lib/research/fetch-page")>("@/lib/research/fetch-page");
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
      expect(real.isPrivateAddress(ip), ip).toBe(true);
    }
    expect(real.isPrivateAddress("93.184.216.34")).toBe(false);
    expect((await real.fetchPage("http://127.0.0.1:5434/")).ok).toBe(false);
    expect(await real.fetchPage("http://localhost:3000/")).toMatchObject({ ok: false, reason: "the link points to a private address" });
    expect(await real.fetchPage("http://169.254.169.254/latest/meta-data/")).toMatchObject({ ok: false, reason: "the link points to a private address" });
    expect(await real.fetchPage("file:///etc/passwd")).toMatchObject({ ok: false });
    expect(real.htmlToText("<p>A &amp; B</p><script>x()</script><b>$36</b>")).toBe("A & B $36");
  });
});

describe("research tools", () => {

  it("start_research hands Claude the method and what the brain knows", async () => {
    const out = done<{ method: string; known: unknown[] }>(await run("start_research", { kind: "competitors" }, leoClaude));
    expect(out.method).toMatch(/quote/);
    expect(out.known).toEqual([]);
  });

  it("saving is private and instant, even from Claude", async () => {
    const saved = done<{ claimIds: string[]; skipped: number }>(
      await run(
        "save_research",
        {
          kind: "competitors",
          claims: [
            { subject: "Boy Smells", field: "price", claim: "Kush 8.5 oz candle: $36", sourceUrl: "https://boysmells.example/candles", quote: "Kush 8.5 oz candle — $36.00" },
            { subject: "Boy Smells", field: "price", claim: "Kush 8.5 oz candle sells for $36", sourceUrl: "https://reviews.example/boy-smells", quote: "the Kush 8.5 oz candle sells for $36" },
            { subject: "Boy Smells", field: "reviews", claim: "Scent fades after a week", sourceUrl: "https://reviews.example/boy-smells", quote: "the scent fades after a week" },
            { subject: "Otherbrand", field: "channel", claim: "Sells only on Etsy", sourceUrl: "https://otherbrand.example/", quote: "sold only on Amazon" },
          ],
        },
        leoClaude,
      ),
    );
    ids = saved.claimIds;
    expect(ids).toHaveLength(4);
    expect(saved.skipped).toBe(0);
    const ownerSees = done<{ total: number }>(await run("list_research", {}, owner));
    expect(ownerSees.total).toBe(0);
    const rows = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.researchClaims));
    expect(rows).toHaveLength(0);
    const mine = done<{ total: number; claims: { state: string }[] }>(await run("list_research", {}, leo));
    expect(mine.total).toBe(4);
    expect(mine.claims.every((c) => c.state === "saved")).toBe(true);
  });

  it("can't be proposed before it's checked", async () => {
    const out = await run("propose_to_brain", { claimIds: ids }, leoClaude);
    expect(out).toMatchObject({ status: "denied", reason: "invalid_input" });
    expect((out as { message: string }).message).toMatch(/not checked yet/);
  });

  it("check_research finds quotes on their pages and says what to fix", async () => {
    const out = done<{ passed: number; results: { id: string; passed: boolean; problems?: string[]; secondLook?: boolean }[] }>(
      await run("check_research", { claimIds: ids }, leoClaude),
    );
    expect(out.passed).toBe(3);
    const byId = new Map(out.results.map((r) => [r.id, r]));
    expect(byId.get(ids[0])).toEqual({ id: ids[0], passed: true, secondLook: true }); // a price always gets a second look
    expect(byId.get(ids[3])!.problems![0]).toMatch(/quote isn't on the page/);
    const mine = done<{ claims: { id: string; state: string; problems?: string[] }[] }>(await run("list_research", {}, leoClaude));
    expect(mine.claims.find((c) => c.id === ids[3])).toMatchObject({ state: "needs_fixing" });
  });

  it("only passing claims go to the owner, who sees each with its quote and keeps some", async () => {
    expect(await run("propose_to_brain", { claimIds: ids }, leoClaude)).toMatchObject({ status: "denied" });
    const out = await run("propose_to_brain", { claimIds: ids.slice(0, 3), reason: "Pricing check for launch" }, leoClaude);
    expect(out.status).toBe("pending_approval");
    const again = await run("propose_to_brain", { claimIds: [ids[0]] }, leoClaude);
    expect((again as { message: string }).message).toMatch(/already waiting/);

    const view = await approvalsView(owner);
    const card = view.items.find((i) => i.tool === "propose_to_brain")!;
    expect(card.research!.claims.map((c) => c.claim)).toEqual(["Kush 8.5 oz candle: $36", "Kush 8.5 oz candle sells for $36", "Scent fades after a week"]);
    expect(card.research!.claims[0]).toMatchObject({ site: "boysmells.example", sources: 2, needsSecondLook: true });

    // The owner keeps the first and third claims.
    const decided = await approvals.decide((out as { approvalId: string }).approvalId, "approved", owner, undefined, { only: [0, 2] });
    expect(decided).toMatchObject({ decision: "approved", outcome: { status: "done", output: { added: 2, subjects: ["Boy Smells"] } } });

    const comp = await competitorsView(leo);
    expect(comp.competitors).toHaveLength(1);
    expect(comp.competitors[0].facts.map((f) => f.claim).sort()).toEqual(["Kush 8.5 oz candle: $36", "Scent fades after a week"]);

    // The approved claims' private copies are gone (the brain keeps its own); the one left out stays, marked.
    const mine = done<{ note?: string; claims: { id: string; state: string }[] }>(await run("list_research", {}, leoClaude));
    const state = new Map(mine.claims.map((c) => [c.id, c.state]));
    expect([state.get(ids[0]), state.get(ids[1]), state.get(ids[2])]).toEqual([undefined, "not_accepted", undefined]);
    expect(mine.note).toMatch(/deleted 60 days after saving/);

    const brain = done<{ competitors: { name: string; facts: unknown[] }[] }>(await run("list_research", { from: "brain" }, owner));
    expect(brain.competitors[0]).toMatchObject({ name: "Boy Smells" });
    expect(brain.competitors[0].facts).toHaveLength(2);
  });

  it("a repeat of what the brain holds fails its check", async () => {
    const { claimIds } = done<{ claimIds: string[] }>(
      await run(
        "save_research",
        { kind: "competitors", claims: [{ subject: "boy smells", field: "reviews", claim: "Scent fades after a week", sourceUrl: "https://reviews.example/boy-smells", quote: "scent fades after a week" }] },
        leoClaude,
      ),
    );
    const out = done<{ passed: number; results: { problems?: string[] }[] }>(await run("check_research", { claimIds }, leoClaude));
    expect(out.passed).toBe(0);
    expect(out.results[0].problems!.join()).toMatch(/Already in the brain/);
  });
});

describe("a teammate's second look", () => {
  let sam: Ctx;
  let approvalId: string;
  let actionId: string;

  it("with no one but the proposer and the owner, flagged claims go straight to the owner, marked", async () => {
    // Up to here the brand is Maya and Leo only: the request above was approvable at once (it was approved).
    const done1 = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select({ input: schema.actions.input }).from(schema.actions).where(eq(schema.actions.tool, "propose_to_brain")));
    expect(done1[0].input.secondLook).toBe("no_teammate");
  });

  it("with a teammate, the owner can't approve until they've looked", async () => {
    const samId = await user(`r-sam-${tag}@test.dev`, "Sam");
    await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: samId, role: "member" }));
    sam = personCtx({ brandId, userId: samId, role: "member", surface: "web" });

    page("https://otherbrand.example/shop", "12 oz Soy Candle $42.00. Sold on Etsy and our own site.");
    const { claimIds } = done<{ claimIds: string[] }>(
      await run(
        "save_research",
        {
          kind: "competitors",
          claims: [
            { subject: "Otherbrand", field: "price", claim: "12 oz soy candle: $42", sourceUrl: "https://otherbrand.example/shop", quote: "12 oz Soy Candle $42.00" },
            { subject: "Otherbrand", field: "price", claim: "Their bestseller is $42", sourceUrl: "https://otherbrand.example/shop", quote: "Soy Candle $42.00" },
            { subject: "Otherbrand", field: "channel", claim: "Sold on Etsy", sourceUrl: "https://otherbrand.example/shop", quote: "Sold on Etsy" },
          ],
        },
        leoClaude,
      ),
    );
    done(await run("check_research", { claimIds }, leoClaude));
    const out = await run("propose_to_brain", { claimIds }, leoClaude);
    expect(out.status).toBe("pending_approval");
    ({ approvalId, actionId } = out as { approvalId: string; actionId: string });

    await expect(approvals.decide(approvalId, "approved", owner)).rejects.toThrow(/second look/);
    const card = (await approvalsView(owner)).items.find((i) => i.approvalId === approvalId)!.research!;
    expect(card).toMatchObject({ secondLook: "needed", review: null });

    // Sam sees it on the Competitors page, with only the flagged claims; Leo and Maya don't.
    const forSam = (await competitorsView(sam)).toReview;
    expect(forSam).toHaveLength(1);
    expect(forSam[0].claims.map((c) => c.n)).toEqual([0, 1, 2]); // all single-source here
    expect((await competitorsView(leo)).toReview).toHaveLength(0);
    expect((await competitorsView(owner)).toReview).toHaveLength(0);
  });

  it("only a teammate who isn't the proposer or the owner, and not their AI, can give it", async () => {
    await expect(recordReview(leo, actionId, [])).rejects.toThrow(/other than the person who proposed/);
    await expect(recordReview(owner, actionId, [])).rejects.toThrow(/owner decides/);
    const samClaude = agentCtx(personCtx({ brandId, userId: sam.principalId, role: "member", surface: "mcp", scopes: ["brand:read"] }), "mcp:x");
    await expect(recordReview(samClaude, actionId, [])).rejects.toThrow(/not by an AI/);
  });

  it("struck claims can't be approved; the owner approves from the rest", async () => {
    expect(await recordReview(sam, actionId, [0, 2])).toEqual({ kept: 2, struck: 1 });
    await expect(recordReview(sam, actionId, [0])).rejects.toThrow(/already/);
    expect((await competitorsView(sam)).toReview).toHaveLength(0);

    const card = await withBrand({ brandId, userId: ownerId }, async (tx) => {
      const [a] = await tx.select().from(schema.actions).where(eq(schema.actions.id, actionId));
      return researchCardOf(tx, owner, { tool: a.tool, input: a.input, actionId, requestedBy: a.principalId, createdAt: a.createdAt });
    });
    expect(card).toMatchObject({ review: { by: "Sam", struck: 1 } });
    expect(card!.claims.map((c) => c.struck)).toEqual([false, true, false]);

    // Even approving "all", or ticking the struck one, adds only what Sam kept.
    const decided = await approvals.decide(approvalId, "approved", owner, undefined, { only: [1, 2] });
    expect(decided).toMatchObject({ outcome: { status: "done", output: { added: 1 } } });
    const other = (await competitorsView(owner)).competitors.find((c) => c.name === "Otherbrand")!;
    expect(other.facts.map((f) => f.claim)).toEqual(["Sold on Etsy"]);
  });
});

describe("reviewers named by the owner", () => {
  let tom: Ctx;
  let samId: string;
  const propose = async () => {
    page("https://named.example/", "Kit price $55. Sold at Target.");
    const { claimIds } = done<{ claimIds: string[] }>(
      await run("save_research", { kind: "competitors", claims: [{ subject: `Named ${randomUUID().slice(0, 6)}`, field: "price", claim: "Kit: $55", sourceUrl: "https://named.example/", quote: "Kit price $55" }] }, leoClaude),
    );
    done(await run("check_research", { claimIds }, leoClaude));
    return (await run("propose_to_brain", { claimIds }, leoClaude)) as { approvalId: string; actionId: string };
  };

  it("only the owner, on the web, can name them, and only teammates who aren't the owner", async () => {
    samId = (await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.users).where(eq(schema.users.email, `r-sam-${tag}@test.dev`))))[0].id;
    const tomId = await user(`r-tom-${tag}@test.dev`, "Tom");
    await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: tomId, role: "member" }));
    tom = personCtx({ brandId, userId: tomId, role: "member", surface: "web" });

    expect(await run("set_research_reviewers", { userIds: [samId] }, leo)).toMatchObject({ status: "denied", reason: "role" });
    const ownerClaude = agentCtx(personCtx({ brandId, userId: ownerId, role: "owner", surface: "mcp", scopes: ["brand:read", "brand:write"] }), "mcp:x");
    expect((await run("set_research_reviewers", { userIds: [samId] }, ownerClaude)).status).toBe("denied");
    expect(await run("set_research_reviewers", { userIds: [ownerId] }, owner)).toMatchObject({ status: "failed" });
    expect(done(await run("set_research_reviewers", { userIds: [samId] }, owner))).toEqual({ reviewers: 1, changed: true });
  });

  it("only named reviewers see and review a request, until it has waited 72 hours", async () => {
    const { approvalId, actionId } = await propose();
    expect((await competitorsView(sam())).toReview.map((r) => r.actionId)).toContain(actionId);
    expect((await competitorsView(tom)).toReview.map((r) => r.actionId)).not.toContain(actionId);
    await expect(recordReview(tom, actionId, [0])).rejects.toThrow(/named other reviewers/);

    const card = (await approvalsView(owner)).items.find((i) => i.approvalId === approvalId)!.research!;
    expect(card.waitingFor!.names).toEqual(["Sam"]);

    // 73 hours on, it's open to everyone eligible.
    await withBrand({ brandId, userId: ownerId }, (tx) => tx.update(schema.actions).set({ createdAt: new Date(Date.now() - 73 * 3600_000) }).where(eq(schema.actions.id, actionId)));
    expect((await competitorsView(tom)).toReview.map((r) => r.actionId)).toContain(actionId);
    expect(await recordReview(tom, actionId, [0])).toEqual({ kept: 1, struck: 0 });
  });

  it("a named reviewer never reviews their own research; with nobody else named, it's open", async () => {
    done(await run("set_research_reviewers", { userIds: [leoId] }, owner));
    const { actionId } = await propose();
    expect((await competitorsView(tom)).toReview.map((r) => r.actionId)).toContain(actionId);
    expect((await competitorsView(leo)).toReview.map((r) => r.actionId)).not.toContain(actionId);
    done(await run("set_research_reviewers", { userIds: [] }, owner));
  });

  const sam = () => personCtx({ brandId, userId: samId, role: "member", surface: "web" });
});

describe("keeping research small", () => {
  const claim = (claim: string) => ({ subject: "Lumen Co", field: "positioning", claim, sourceUrl: "https://lumen.example/", quote: claim });
  const save = async (claims: unknown[]) => done<{ claimIds: string[]; skipped: number }>(await run("save_research", { kind: "competitors", claims }, leoClaude));
  const exists = async (id: string) => (await withBrand({ brandId, userId: leoId }, (tx) => tx.select().from(schema.researchClaims))).some((r) => r.id === id);
  const days = (n: number) => new Date(Date.now() + n * 86_400_000);

  it("saving the same claim again keeps one copy", async () => {
    const first = await save([claim("Luxury candles for gifting")]);
    const again = await save([claim("luxury candles, for gifting!"), claim("Luxury candles for gifting"), claim("Sold in 40 stores")]);
    expect(again.skipped).toBe(2);
    expect(again.claimIds[0]).toBe(first.claimIds[0]);
    expect(again.claimIds[1]).toBe(first.claimIds[0]);
    expect(again.claimIds[2]).not.toBe(first.claimIds[0]);
  });

  it("the worker deletes claims never sent after 60 days and declined ones after 30, never waiting ones", async () => {
    const [unsent] = (await save([claim("Unsent claim")])).claimIds;
    page("https://lumen.example/", "Waiting claim. Unsent claim.");
    const [waiting] = (await save([claim("Waiting claim")])).claimIds;
    done(await run("check_research", { claimIds: [waiting] }, leoClaude));
    expect((await run("propose_to_brain", { claimIds: [waiting] }, leoClaude)).status).toBe("pending_approval");
    const declined = ids[1]; // left out of the batch the owner approved above

    await sweepResearchClaims(days(29));
    expect([await exists(unsent), await exists(declined), await exists(waiting)]).toEqual([true, true, true]);
    await sweepResearchClaims(days(31));
    expect([await exists(unsent), await exists(declined), await exists(waiting)]).toEqual([true, false, true]);
    await sweepResearchClaims(days(61));
    expect([await exists(unsent), await exists(waiting)]).toEqual([false, true]);
    await sweepResearchClaims(days(400));
    expect(await exists(waiting)).toBe(true);
  });
});

describe("token budget (status doc: token rules for the new tools)", () => {
  const RESEARCH = ["start_research", "save_research", "list_research", "check_research", "propose_to_brain"];

  it("the research tools' definitions stay small", async () => {
    const server = createMcpServer({ userId: leoId, clientId: "av_test", clientName: "Test", scopes: ["brand:read", "brand:write"] });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const tools = (await client.listTools()).tools.filter((t) => RESEARCH.includes(t.name));
    expect(tools.map((t) => t.name).sort()).toEqual([...RESEARCH].sort());
    const sizes = Object.fromEntries(tools.map((t) => [t.name, JSON.stringify(t).length]));
    // Budget in characters (about 4 per token). Raise it only on purpose, with the status doc.
    expect(Object.values(sizes).reduce((x, y) => x + y, 0), JSON.stringify(sizes)).toBeLessThanOrEqual(6_500);
    for (const t of tools) expect((t.description ?? "").length, t.name).toBeLessThanOrEqual(200);
    await client.close();
  });

  it("replies stay small", async () => {
    const list = await run("list_research", { limit: 20 }, leoClaude);
    expect(JSON.stringify(done(list)).length).toBeLessThanOrEqual(4_000);
    const start = await run("start_research", { kind: "competitors" }, leoClaude);
    expect(JSON.stringify(done(start)).length).toBeLessThanOrEqual(3_000);
  });
});
