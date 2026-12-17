import { randomUUID } from "node:crypto";
import type { Brief, Ctx, KnowledgeService, SearchHit, SourceKind, Trust, Visibility } from "@/lib/contracts";
import { SOURCE_PRECEDENCE } from "@/lib/contracts";
import { InvalidStateError, NotFoundError, withBrand } from "@/lib/core";
import { canSee } from "@/lib/identity";
import { getBrief } from "./brief";

/**
 * M2 fake (P0-17): the brief is real (brief_versions, under RLS); everything else is in memory, kept apart per
 * brand. Search is keyword overlap, not hybrid retrieval, but it keeps the rules Phase 1 must keep: viewer
 * filtering before anything is returned, citations on every hit, the token budget, uploads start restricted,
 * and promotion is an Action that changes nothing until it is approved.
 */

export interface KnowledgeItem {
  id: string;
  brandId: string;
  title: string;
  text: string;
  source: SourceKind;
  trust: Trust;
  visibility: Visibility;
  /** The person a private item (a memory) belongs to. */
  ownerId: string | null;
  version: number;
}

/** An item as the seed or a test writes it; the brand and id are filled in. */
export type KnowledgeSeed = Omit<KnowledgeItem, "id" | "brandId" | "version" | "ownerId"> & { ownerId?: string | null; origin?: string };

export interface FakeKnowledge extends KnowledgeService {
  /** Loads items into a brand, as the seed does. */
  load(brandId: string, items: KnowledgeSeed[]): string[];
  /** A private memory of the principal's (Phase 1: personal agents write these). */
  addMemory(text: string, ctx: Ctx): Promise<{ itemId: string }>;
  /** What an approval decision on a promotion does. In Phase 1 the runner calls this through the approved Action. */
  settlePromotion(actionId: string, decision: "approved" | "rejected"): void;
  /** One item, if this viewer may see it. M8 uses it to check what may be shared. */
  find(itemId: string, ctx: Ctx): KnowledgeItem | null;
}

/** Sources that come from uploads and connectors: restricted until someone reviews them. */
const UNREVIEWED: readonly SourceKind[] = ["document", "product_record"];
const DEFAULT_LIMIT = 10;
const DEFAULT_BUDGET = 5000;

export const approxTokens = (text: string) => Math.ceil(text.length / 4);
const words = (s: string) => s.toLowerCase().match(/[a-z0-9$]+/g)?.filter((w) => w.length > 2) ?? [];

export function createFakeKnowledge(): FakeKnowledge {
  const items = new Map<string, KnowledgeItem>();
  const promotions = new Map<string, string>(); // actionId → itemId

  const mine = (ctx: Ctx) => [...items.values()].filter((i) => i.brandId === ctx.brandId && canSee(ctx, i));

  return {
    async getBrief(ctx: Ctx): Promise<Brief> {
      const brief = await withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, (tx) => getBrief(tx, ctx.brandId));
      if (!brief) throw new NotFoundError("This brand has no brief");
      return { version: brief.version, fields: brief.fields };
    },

    async search(query, ctx, opts = {}) {
      const terms = new Set(words(query));
      if (!terms.size) return [];
      const scored = mine(ctx)
        .map((item) => {
          const hay = new Set(words(`${item.title} ${item.text}`));
          const matched = [...terms].filter((t) => hay.has(t)).length;
          return { item, score: matched / terms.size };
        })
        .filter((s) => s.score > 0)
        // Best match first; on a tie, the source that wins disagreements (SOURCE_PRECEDENCE) first.
        .sort((a, b) => b.score - a.score || SOURCE_PRECEDENCE.indexOf(a.item.source) - SOURCE_PRECEDENCE.indexOf(b.item.source));

      const hits: SearchHit[] = [];
      let budget = opts.budgetTokens ?? DEFAULT_BUDGET;
      for (const { item, score } of scored) {
        if (hits.length >= (opts.limit ?? DEFAULT_LIMIT)) break;
        const cost = approxTokens(item.text);
        if (cost > budget) continue;
        budget -= cost;
        hits.push({
          text: item.text,
          trust: item.trust,
          visibility: item.visibility,
          score,
          citation: { itemId: item.id, title: item.title, source: item.source, version: item.version },
        });
      }
      return hits;
    },

    async addKnowledge(item, ctx) {
      if (item.source === "brief" || item.source === "beliefs") {
        throw new InvalidStateError(`${item.source} isn't added as an item: it has its own versioned record`);
      }
      const id = randomUUID();
      const visibility = item.visibility ?? (UNREVIEWED.includes(item.source) ? "restricted" : "brand");
      items.set(id, { ...item, id, brandId: ctx.brandId, visibility, ownerId: visibility === "private" ? ctx.principalId : null, version: 1 });
      return { itemId: id };
    },

    async addMemory(text, ctx) {
      const id = randomUUID();
      items.set(id, { id, brandId: ctx.brandId, title: text.slice(0, 60), text, source: "note", trust: "internal", visibility: "private", ownerId: ctx.principalId, version: 1 });
      return { itemId: id };
    },

    async promote(memoryItemId, ctx) {
      const item = items.get(memoryItemId);
      // Someone else's memory gets the same answer as one that doesn't exist.
      if (!item || item.brandId !== ctx.brandId || item.visibility !== "private" || item.ownerId !== ctx.principalId) {
        throw new NotFoundError("Memory item not found");
      }
      const actionId = randomUUID();
      promotions.set(actionId, item.id);
      return { actionId };
    },

    settlePromotion(actionId, decision) {
      const itemId = promotions.get(actionId);
      if (!itemId) throw new NotFoundError("No promotion with that action");
      promotions.delete(actionId);
      const item = items.get(itemId);
      if (decision === "approved" && item) items.set(itemId, { ...item, visibility: "brand", ownerId: null, version: item.version + 1 });
    },

    load(brandId, seeds) {
      return seeds.map((s) => {
        const id = randomUUID();
        items.set(id, { ...s, id, brandId, ownerId: s.ownerId ?? null, version: 1 });
        return id;
      });
    },

    find(itemId, ctx) {
      const item = items.get(itemId);
      return item && item.brandId === ctx.brandId && canSee(ctx, item) ? item : null;
    },
  };
}
