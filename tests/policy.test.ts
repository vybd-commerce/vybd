import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { db, schema, sql } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { agentCtx, personCtx } from "@/lib/core/ctx";
import { createToolRunner } from "@/lib/core/runner";
import { withBrand } from "@/lib/core/tenant";
import { appTool, createRegistry } from "@/lib/core/tools";
import { createBrand } from "@/lib/identity/brands";
import { decide, EMPTY_POLICY, loadBrandPolicy, parseMoneyCents } from "@/lib/policy";
import { createPolicyEngine } from "@/lib/policy/engine";
import { POLICY_CASES } from "../evals/policy/cases";

// The brand agent acting for an owner, as in a chat run. Cases set ctx.actor to test a person acting themselves.
const baseCtx: Ctx = agentCtx(personCtx({ brandId: "b", userId: "u", role: "owner", surface: "web" }), "a");

describe("policy eval set", () => {
  it("has at least 30 cases", () => {
    expect(POLICY_CASES.length).toBeGreaterThanOrEqual(30);
  });

  for (const c of POLICY_CASES) {
    it(c.name, () => {
      const action = {
        tool: c.action.tool ?? "some_tool",
        actionClass: c.action.actionClass,
        input: c.action.input ?? {},
        estCredits: c.action.estCredits ?? 0,
        idempotencyKey: "k",
      };
      const ctx = { ...baseCtx, ...c.ctx };
      const d = decide(action, ctx, { ...EMPTY_POLICY, ...c.policy });
      expect(d.verdict).toBe(c.expect);
      if (c.rule) expect(d.verdict === "block" && d.rule).toBe(c.rule);
      expect(d.reasons.length).toBeGreaterThan(0);
    });
  }
});

describe("money parsing", () => {
  it("reads common price formats", () => {
    expect(parseMoneyCents("$40")).toBe(4000);
    expect(parseMoneyCents("1,299.50")).toBe(129950);
    expect(parseMoneyCents("USD 39.5")).toBe(3950);
    expect(parseMoneyCents(29.99)).toBe(2999);
    expect(parseMoneyCents("cheap")).toBeNull();
    expect(parseMoneyCents(null)).toBeNull();
  });
});

// ---------- against the database ----------

let owner: string;
let brandId: string;
let otherOwner: string;
let otherBrand: string;
const inBrand = <T>(fn: Parameters<typeof withBrand<T>>[1]) => withBrand({ brandId, userId: owner }, fn);

beforeAll(async () => {
  const [a] = await db.insert(schema.users).values({ email: `policy-${randomUUID()}@test.dev` }).returning();
  const [b] = await db.insert(schema.users).values({ email: `policy-other-${randomUUID()}@test.dev` }).returning();
  owner = a.id;
  otherOwner = b.id;
  brandId = (await createBrand(owner, { name: "Policy Co" })).id;
  otherBrand = (await createBrand(otherOwner, { name: "Other Policy Co" })).id;
});

afterAll(async () => {
  await sql.end();
});

describe("loading a brand's policy", () => {
  it("uses the newest version per class, active hard rules only, and skips unreadable checks", async () => {
    await inBrand(async (tx) => {
      await tx.insert(schema.policies).values([
        { brandId, actionClass: "write_knowledge", mode: "ask", version: 1 },
        { brandId, actionClass: "write_knowledge", mode: "auto", version: 2 },
        { brandId, actionClass: "instant_tool", mode: "auto", version: 1, limits: { dailyCredits: 10 } },
      ]);
      await tx.insert(schema.beliefs).values([
        { brandId, kind: "rule", text: "Never under $30", check: { type: "price_floor", minCents: 3000 } },
        { brandId, kind: "rule", text: "Old floor", check: { type: "price_floor", minCents: 9000 }, active: false },
        { brandId, kind: "rule", text: "Broken", check: { type: "price_floor", minCents: "lots" } },
        { brandId, kind: "rule", text: "Sounds like us" },
        { brandId, kind: "voice", text: "Warm and plain" },
      ]);
      const p = await loadBrandPolicy(tx, brandId);
      expect(p.overrides.write_knowledge).toEqual({ mode: "auto", version: 2, limits: {} });
      expect(p.overrides.instant_tool?.limits).toEqual({ dailyCredits: 10 });
      expect(p.rules.map((r) => r.text)).toEqual(["Never under $30"]);
    });
  });

  it("counts today's executed instant-tool credits", async () => {
    await inBrand(async (tx) => {
      const base = {
        brandId,
        principalId: owner,
        actorKind: "agent" as const,
        actorId: "a",
        surface: "web" as const,
        tool: "scan",
        actionClass: "instant_tool" as const,
        input: {},
        verdict: "auto" as const,
      };
      await tx.insert(schema.actions).values([
        { ...base, idempotencyKey: randomUUID(), estCredits: "4", status: "executed" },
        { ...base, idempotencyKey: randomUUID(), estCredits: "3", status: "executed" },
        { ...base, idempotencyKey: randomUUID(), estCredits: "100", status: "failed" },
      ]);
      expect((await loadBrandPolicy(tx, brandId)).instantCreditsToday).toBe(7);
    });
  });

  it("one brand's policy never applies to another", async () => {
    const engine = createPolicyEngine();
    const action = { tool: "update_brief", actionClass: "write_knowledge" as const, input: { field: "price", value: "$10" }, estCredits: 0, idempotencyKey: "k" };
    const mine = await engine.evaluate(action, personCtx({ brandId, userId: owner, role: "owner", surface: "web" }));
    const theirs = await engine.evaluate(action, agentCtx(personCtx({ brandId: otherBrand, userId: otherOwner, role: "owner", surface: "web" }), "a"));
    expect(mine).toMatchObject({ verdict: "block", rule: "rule:price_floor" });
    expect(theirs.verdict).toBe("ask");
  });
});

describe("runner with the real policy engine", () => {
  const setPrice = appTool({
    name: "set_price",
    description: "Set the product price in the brief.",
    input: z.object({ price: z.string() }),
    output: z.object({ ok: z.boolean() }),
    actionClass: "write_knowledge",
    scope: "brand:write",
    estCredits: 0,
    visibility: "brand",
    handler: async () => ({ ok: true }),
  });
  const runner = createToolRunner({ registry: createRegistry([setPrice]), policy: createPolicyEngine() });
  const k = () => randomUUID();

  it("the brand set brief edits to auto, so a web edit runs", async () => {
    const out = await runner.run("set_price", { price: "$45" }, personCtx({ brandId, userId: owner, role: "owner", surface: "web" }), { idempotencyKey: k() });
    expect(out).toMatchObject({ status: "done", output: { ok: true } });
  });

  it("the same edit from Claude over MCP waits for approval", async () => {
    const mcp = personCtx({ brandId, userId: owner, role: "owner", surface: "mcp", scopes: ["brand:read", "brand:write"] });
    expect((await runner.run("set_price", { price: "$45" }, mcp, { idempotencyKey: k() })).status).toBe("pending_approval");
  });

  it("the same edit in a tainted run waits for approval", async () => {
    const tainted: Ctx = { ...personCtx({ brandId, userId: owner, role: "owner", surface: "worker" }), tainted: true };
    expect((await runner.run("set_price", { price: "$45" }, tainted, { idempotencyKey: k() })).status).toBe("pending_approval");
  });

  it("a price under the brand's floor is blocked and recorded with the rule", async () => {
    const out = await runner.run("set_price", { price: "$12" }, personCtx({ brandId, userId: owner, role: "owner", surface: "web" }), {
      idempotencyKey: k(),
    });
    expect(out).toMatchObject({ status: "blocked", rule: "rule:price_floor" });
    expect((out as { reasons: string[] }).reasons[0]).toMatch(/under the floor of 30.00/);
  });
});
