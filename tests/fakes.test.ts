import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { createBillingService } from "@/lib/billing";
import { personCtx } from "@/lib/core";
import { createBrand } from "@/lib/identity";
import { ROOTWELL_SOURCES, rootwellFakes, seedRootwell, type Rootwell, type RootwellFakes } from "@/lib/seed";
import { approvals, runner } from "@/lib/system";
import { signWebhook } from "@/lib/work-bridge";
import { billingContract, connectorsContract, jobsContract, knowledgeContract, onboardingContract, workBridgeContract, type Base } from "./contract-suites";

/** P0-17: the Phase 0 fakes pass the same contract suites Phase 1's real modules will. */

const SECRET = "test-webhook-secret";
let rootwell: Rootwell;
let fakes: RootwellFakes;
let outsider: Ctx;
let shareableItemId: string;
let restrictedItemId: string;

async function newBrand(name: string) {
  const [u] = await db.insert(schema.users).values({ email: `founder-${randomUUID()}@test.dev` }).returning();
  const brand = await createBrand(u.id, { name });
  return personCtx({ brandId: brand.id, userId: u.id, role: "owner", surface: "web" });
}

beforeAll(async () => {
  rootwell = await seedRootwell({ emailTag: randomUUID().slice(0, 8) });
  fakes = await rootwellFakes(rootwell, { runner, webhookSecret: SECRET });
  outsider = await newBrand("Elsewhere Goods");
  const owner = rootwell.ctx.owner;
  shareableItemId = (await fakes.knowledge.search("wick supplier lead-free burn test reports", owner))[0].citation.itemId;
  restrictedItemId = (await fakes.knowledge.search("unit cost margin", owner))[0].citation.itemId;
});

afterAll(async () => {
  await sql.end();
});

const base = (): Base => ({ rootwell, outsider });

knowledgeContract("fake", () => ({
  ...base(),
  svc: fakes.knowledge,
  addMemory: async (text, ctx) => (await fakes.knowledge.addMemory(text, ctx)).itemId,
  settle: async (actionId, decision) => fakes.knowledge.settlePromotion(actionId, decision),
}));
jobsContract("fake", () => ({ ...base(), svc: fakes.jobs }));
connectorsContract("fake", () => ({ ...base(), svc: fakes.connectors, knowledge: fakes.knowledge, connected: "google_drive", recordWord: "wholesale" }));
workBridgeContract("fake", () => ({
  ...base(),
  svc: fakes.workBridge,
  knowledge: fakes.knowledge,
  shareableItemId,
  restrictedItemId,
  sign: (body) => signWebhook(body, SECRET),
}));
billingContract("real ledger", () => ({ ...base(), svc: createBillingService() }));
onboardingContract("fake", () => ({
  ...base(),
  svc: fakes.onboarding,
  async syncedBrand() {
    // The fakes keep brands apart, so a second brand can share Rootwell's.
    const ctx = await newBrand("Synced Co");
    await fakes.connectors.connect("google_drive", ctx, ROOTWELL_SOURCES.google_drive);
    await fakes.connectors.sync("google_drive", ctx);
    return { ctx, pendingActionIds: async () => (await approvals.listPending(ctx)).map((i) => i.actionId) };
  },
}));

describe("the Rootwell seed", () => {
  it("has the team, the brief, two hard rules and each seat's credits", async () => {
    expect(rootwell.ctx.owner.role).toBe("owner");
    expect(rootwell.ctx.ops.role).toBe("member");
    expect((await fakes.knowledge.getBrief(rootwell.ctx.ops)).version).toBe(2);
    expect((await createBillingService().balance(rootwell.ctx.owner)).credits).toBeGreaterThanOrEqual(18_000 - 1_000);
  });
});

describe("fake-only behaviour", () => {
  it("jobs follow the state machine", async () => {
    const ctx = rootwell.ctx.ops;
    const { jobId } = await fakes.jobs.quote("find_suppliers", {}, ctx);
    await expect(fakes.jobs.advance(jobId, "delivered", ctx)).rejects.toThrow(/can't become delivered/);
    for (const s of ["approved", "in_progress", "delivered", "in_progress", "delivered", "accepted"] as const) await fakes.jobs.advance(jobId, s, ctx);
    await expect(fakes.jobs.advance(jobId, "cancelled", ctx)).rejects.toThrow();
  });

  it("a gig keeps a frozen copy of what was shared", async () => {
    const { gigId } = await fakes.workBridge.postGig({ title: "Wicks", brief: "Find wicks.", sharedItemIds: [shareableItemId], budgetCents: 10_000 }, rootwell.ctx.owner);
    const gig = fakes.workBridge.gig(gigId, rootwell.ctx.owner);
    expect(gig.snapshot).toEqual([expect.objectContaining({ itemId: shareableItemId, text: expect.stringMatching(/5,000 wicks/) })]);
    const body = JSON.stringify({ deliveryId: randomUUID(), gigId, event: "completed" });
    await fakes.workBridge.handleWebhook(body, signWebhook(body, SECRET));
    expect(fakes.workBridge.gig(gigId, rootwell.ctx.owner).status).toBe("completed");
    expect(() => fakes.workBridge.gig(gigId, outsider)).toThrow();
  });
});
