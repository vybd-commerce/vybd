import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type {
  BillingService,
  ConnectorId,
  ConnectorService,
  Ctx,
  JobService,
  KnowledgeService,
  OnboardingService,
  WorkBridge,
} from "@/lib/contracts";
import type { Rootwell } from "@/lib/seed";

/**
 * Contract suites (P0-17). Each one checks an interface in src/lib/contracts against the Rootwell seed, using
 * only what the contract promises. tests/fakes.test.ts runs them against the Phase 0 fakes; in Phase 1 each
 * module owner runs the same suite against the real implementation (write a harness, call the suite).
 */

export interface Base {
  rootwell: Rootwell;
  /** The owner of a second brand, to check that nothing crosses brands. */
  outsider: Ctx;
}

const texts = (hits: { text: string }[]) => hits.map((h) => h.text).join("\n");

// ---------- M2 ----------

export interface KnowledgeHarness extends Base {
  svc: KnowledgeService;
  /** Writes a private memory for ctx's principal (personal agents do this in Phase 1). */
  addMemory(text: string, ctx: Ctx): Promise<string>;
  /** Applies an approval decision on the Action promote() returned. */
  settle(actionId: string, decision: "approved" | "rejected"): Promise<void>;
}

export function knowledgeContract(name: string, harness: () => KnowledgeHarness) {
  describe(`KnowledgeService contract: ${name}`, () => {
    it("serves the current brief", async () => {
      const { svc, rootwell } = harness();
      const brief = await svc.getBrief(rootwell.ctx.marketer);
      expect(brief.version).toBeGreaterThanOrEqual(2);
      expect(brief.fields.price).toBe("$34 per 8 oz candle");
    });

    it("returns cited, labelled hits", async () => {
      const { svc, rootwell } = harness();
      const hits = await svc.search("winter collection scents", rootwell.ctx.marketer);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0].text).toMatch(/cedar, smoked orange and fir/);
      for (const h of hits) {
        expect(h.citation).toMatchObject({ itemId: expect.any(String), title: expect.any(String), version: expect.any(Number) });
        expect(["trusted", "internal", "external"]).toContain(h.trust);
        expect(h.score).toBeGreaterThan(0);
      }
    });

    it("never returns what the viewer can't see: restricted items, other people's memories, other brands", async () => {
      const { svc, rootwell, outsider } = harness();
      expect(texts(await svc.search("unit cost margin", rootwell.ctx.owner))).toMatch(/\$9\.80/);
      expect(texts(await svc.search("unit cost margin", rootwell.ctx.marketer))).not.toMatch(/\$9\.80/);

      expect(texts(await svc.search("raising cedar price holidays", rootwell.ctx.owner))).toMatch(/\$36/);
      expect(texts(await svc.search("raising cedar price holidays", rootwell.ctx.marketer))).not.toMatch(/\$36/);
      expect(texts(await svc.search("refill pouch", rootwell.ctx.owner))).not.toMatch(/refill pouch/);

      expect(await svc.search("winter collection cedar candle", outsider)).toEqual([]);
    });

    it("keeps to the limit and the token budget", async () => {
      const { svc, rootwell } = harness();
      expect((await svc.search("candle", rootwell.ctx.owner, { limit: 1 })).length).toBeLessThanOrEqual(1);
      const hits = await svc.search("candle wick price scents", rootwell.ctx.owner, { budgetTokens: 40 });
      // About four characters a token.
      expect(hits.reduce((n, h) => n + Math.ceil(h.text.length / 4), 0)).toBeLessThanOrEqual(40);
    });

    it("starts uploads restricted, and refuses the brief and beliefs as items", async () => {
      const { svc, rootwell } = harness();
      const marker = `zephyrwick-${randomUUID().slice(0, 8)}`;
      await svc.addKnowledge({ title: "Supplier quote", text: `Quote from ${marker}: $0.12 per wick.`, source: "document", trust: "external" }, rootwell.ctx.ops);
      const [hit] = await svc.search(marker, rootwell.ctx.owner);
      expect(hit).toMatchObject({ visibility: "restricted", trust: "external" });
      expect(await svc.search(marker, rootwell.ctx.ops)).toEqual([]);

      await expect(svc.addKnowledge({ title: "x", text: "y", source: "brief", trust: "trusted" }, rootwell.ctx.owner)).rejects.toThrow();
    });

    it("promotes a memory only through an approved Action, and only the owner's own", async () => {
      const { svc, rootwell, addMemory, settle } = harness();
      const marker = `lanternfold-${randomUUID().slice(0, 8)}`;
      const itemId = await addMemory(`Boutiques reorder ${marker} every six weeks.`, rootwell.ctx.marketer);
      await expect(svc.promote(itemId, rootwell.ctx.owner)).rejects.toThrow();

      const { actionId } = await svc.promote(itemId, rootwell.ctx.marketer);
      expect(actionId).toEqual(expect.any(String));
      expect(await svc.search(marker, rootwell.ctx.owner)).toEqual([]);
      await settle(actionId, "approved");
      expect((await svc.search(marker, rootwell.ctx.ops))[0]).toMatchObject({ visibility: "brand" });
    });
  });
}

// ---------- M5 ----------

export function jobsContract(name: string, harness: () => Base & { svc: JobService }) {
  describe(`JobService contract: ${name}`, () => {
    it("quotes a fixed price and an ETA, and the job starts quoted", async () => {
      const { svc, rootwell } = harness();
      const q = await svc.quote("find_suppliers", { item: "cotton wick", monthlyVolume: 5000 }, rootwell.ctx.ops);
      expect(q).toMatchObject({ jobId: expect.any(String), priceCents: 14_900, etaDays: expect.any(Number) });
      expect(await svc.status(q.jobId, rootwell.ctx.owner)).toBe("quoted");
    });

    it("refuses unknown job types and other brands' jobs", async () => {
      const { svc, rootwell, outsider } = harness();
      await expect(svc.quote("write_my_novel", {}, rootwell.ctx.ops)).rejects.toThrow();
      const { jobId } = await svc.quote("find_suppliers", {}, rootwell.ctx.ops);
      await expect(svc.status(jobId, outsider)).rejects.toThrow();
    });
  });
}

// ---------- M6 ----------

export interface ConnectorHarness extends Base {
  svc: ConnectorService;
  knowledge: KnowledgeService;
  /** A source that is connected and has records (Rootwell: Google Drive). */
  connected: ConnectorId;
  /** A word that appears in exactly one of its records. */
  recordWord: string;
}

export function connectorsContract(name: string, harness: () => ConnectorHarness) {
  describe(`ConnectorService contract: ${name}`, () => {
    it("lists every source with its state", async () => {
      const { svc, rootwell, connected } = harness();
      const list = await svc.list(rootwell.ctx.owner);
      expect(list.map((c) => c.id).sort()).toEqual(["google_drive", "notion", "shopify", "stripe"]);
      expect(list.find((c) => c.id === connected)?.connected).toBe(true);
    });

    it("refuses to sync a source that isn't connected", async () => {
      const { svc, rootwell } = harness();
      await expect(svc.sync("notion", rootwell.ctx.owner)).rejects.toThrow();
    });

    it("syncs into knowledge as restricted, without duplicates on a second sync", async () => {
      const { svc, knowledge, rootwell, connected, recordWord } = harness();
      const first = await svc.sync(connected, rootwell.ctx.owner);
      expect(first.items).toBeGreaterThan(0);
      await svc.sync(connected, rootwell.ctx.owner);
      const hits = await knowledge.search(recordWord, rootwell.ctx.owner);
      expect(hits.filter((h) => h.text.toLowerCase().includes(recordWord.toLowerCase()))).toHaveLength(1);
      expect(hits[0].visibility).toBe("restricted");
      expect(await knowledge.search(recordWord, rootwell.ctx.marketer)).toEqual([]);
      expect((await svc.list(rootwell.ctx.owner)).find((c) => c.id === connected)?.lastSyncedAt).toBeInstanceOf(Date);
    });

    it("keeps each brand's connections apart", async () => {
      const { svc, outsider, connected } = harness();
      expect((await svc.list(outsider)).find((c) => c.id === connected)?.connected).toBe(false);
      await expect(svc.sync(connected, outsider)).rejects.toThrow();
    });
  });
}

// ---------- M8 ----------

export interface WorkBridgeHarness extends Base {
  svc: WorkBridge;
  knowledge: KnowledgeService;
  /** Ids of a shareable item and of a restricted one. */
  shareableItemId: string;
  restrictedItemId: string;
  sign(body: string): string;
}

export function workBridgeContract(name: string, harness: () => WorkBridgeHarness) {
  describe(`WorkBridge contract: ${name}`, () => {
    const order = (ids: string[]) => ({ title: "Find a wick supplier", brief: "Visit two factories near Portland.", sharedItemIds: ids, budgetCents: 40_000 });

    it("posts a gig with shareable items only", async () => {
      const { svc, rootwell, shareableItemId, restrictedItemId } = harness();
      expect(await svc.postGig(order([shareableItemId]), rootwell.ctx.owner)).toMatchObject({ gigId: expect.any(String) });
      await expect(svc.postGig(order([restrictedItemId]), rootwell.ctx.owner)).rejects.toThrow();
      await expect(svc.postGig(order([shareableItemId]), harness().outsider)).rejects.toThrow();
    });

    it("rejects a webhook with a bad signature", async () => {
      const { svc } = harness();
      await expect(svc.handleWebhook(JSON.stringify({ deliveryId: "d", gigId: "g", event: "completed" }), "00ff")).rejects.toThrow();
    });

    it("files evidence once, as outside content the team must review", async () => {
      const { svc, knowledge, rootwell, shareableItemId, sign } = harness();
      const { gigId } = await svc.postGig(order([shareableItemId]), rootwell.ctx.owner);
      const marker = `emberline-${randomUUID().slice(0, 8)}`;
      const body = JSON.stringify({ deliveryId: randomUUID(), gigId, event: "evidence", evidence: { title: "Factory visit", text: `${marker} passed the lead-free burn test.` } });
      await svc.handleWebhook(body, sign(body));
      await svc.handleWebhook(body, sign(body));
      const hits = await knowledge.search(marker, rootwell.ctx.owner);
      expect(hits).toHaveLength(1);
      expect(hits[0]).toMatchObject({ trust: "external", visibility: "restricted" });
      expect(await knowledge.search(marker, rootwell.ctx.marketer)).toEqual([]);
    });
  });
}

// ---------- M9 ----------

export function billingContract(name: string, harness: () => Base & { svc: BillingService }) {
  describe(`BillingService contract: ${name}`, () => {
    it("charges from the balance, once per ref", async () => {
      const { svc, rootwell } = harness();
      const before = (await svc.balance(rootwell.ctx.owner)).credits;
      expect(before).toBeGreaterThan(0);
      const ref = `job-${randomUUID()}`;
      await svc.charge(rootwell.ctx.owner, 14_900 / 100, "purchase", ref);
      await svc.charge(rootwell.ctx.owner, 14_900 / 100, "purchase", ref);
      expect((await svc.balance(rootwell.ctx.marketer)).credits).toBeCloseTo(before - 149, 4);
      expect(await svc.hasCredits(rootwell.ctx.owner, before - 149)).toBe(true);
      expect(await svc.hasCredits(rootwell.ctx.owner, before)).toBe(false);
    });

    it("refuses a zero or negative charge, and keeps brands apart", async () => {
      const { svc, rootwell, outsider } = harness();
      await expect(svc.charge(rootwell.ctx.owner, 0, "usage")).rejects.toThrow();
      await expect(svc.charge(rootwell.ctx.owner, -5, "usage")).rejects.toThrow();
      const theirs = (await svc.balance(outsider)).credits;
      await svc.charge(rootwell.ctx.owner, 1, "usage");
      expect((await svc.balance(outsider)).credits).toBe(theirs);
    });
  });
}

// ---------- M10 ----------

export interface OnboardingHarness extends Base {
  svc: OnboardingService;
  /** A brand that has synced a source, and the pending approvals its owner sees. */
  syncedBrand(): Promise<{ ctx: Ctx; pendingActionIds(): Promise<string[]> }>;
}

export function onboardingContract(name: string, harness: () => OnboardingHarness) {
  describe(`OnboardingService contract: ${name}`, () => {
    it("knows the next step", async () => {
      const { svc, rootwell, outsider } = harness();
      expect(await svc.nextStep(rootwell.ctx.owner)).toBe("connect_store");
      expect(await svc.nextStep(outsider)).toBe("describe_idea");
    });

    it("won't draft with nothing synced", async () => {
      const { svc, outsider } = harness();
      await expect(svc.draftFromSources(outsider)).rejects.toThrow();
    });

    it("drafts the brief from synced sources as an Action that waits for approval", async () => {
      const { svc, syncedBrand } = harness();
      const brand = await syncedBrand();
      const { actionId } = await svc.draftFromSources(brand.ctx);
      expect(await brand.pendingActionIds()).toContain(actionId);
      expect((await svc.draftFromSources(brand.ctx)).actionId).toBe(actionId);
    });
  });
}
