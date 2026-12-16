import type { ConnectorId, ConnectorService, ConnectorStatus, Ctx, SourceKind } from "@/lib/contracts";
import { InvalidStateError } from "@/lib/core";
import type { FakeKnowledge } from "@/lib/knowledge";

/**
 * M6 fake (P0-17): no OAuth and no outside calls. Each brand has a set of connected sources and canned records
 * per source; sync() writes them into M2 through addKnowledge(), where they start restricted until reviewed.
 * A second sync updates nothing it already wrote (no duplicates), as a real sync must.
 */

export const CONNECTOR_IDS: readonly ConnectorId[] = ["shopify", "google_drive", "notion", "stripe"];

/** What a source holds: store and payment records are product records; files and pages are documents. */
const SOURCE_OF: Record<ConnectorId, SourceKind> = { shopify: "product_record", stripe: "product_record", google_drive: "document", notion: "document" };

export interface ConnectorRecord {
  /** The record's id in the outside system; sync uses it to avoid duplicates. */
  key: string;
  title: string;
  text: string;
}

export interface FakeConnectors extends ConnectorService {
  /** What OAuth does in Phase 1: marks a source connected for this brand, with the records it would return. */
  connect(id: ConnectorId, ctx: Ctx, records?: ConnectorRecord[]): Promise<void>;
  disconnect(id: ConnectorId, ctx: Ctx): Promise<void>;
}

export function createFakeConnectors(deps: { knowledge: FakeKnowledge; now?: () => Date }): FakeConnectors {
  const now = deps.now ?? (() => new Date());
  type State = { records: ConnectorRecord[]; lastSyncedAt?: Date; synced: Set<string> };
  const brands = new Map<string, Map<ConnectorId, State>>();
  const of = (ctx: Ctx) => {
    let m = brands.get(ctx.brandId);
    if (!m) brands.set(ctx.brandId, (m = new Map()));
    return m;
  };

  return {
    async list(ctx) {
      const m = of(ctx);
      return CONNECTOR_IDS.map((id): ConnectorStatus => {
        const s = m.get(id);
        return s ? { id, connected: true, lastSyncedAt: s.lastSyncedAt } : { id, connected: false };
      });
    },

    async sync(id, ctx) {
      const state = of(ctx).get(id);
      if (!state) throw new InvalidStateError(`${id} isn't connected for this brand`);
      let items = 0;
      for (const r of state.records) {
        if (state.synced.has(r.key)) continue;
        await deps.knowledge.addKnowledge({ title: r.title, text: r.text, source: SOURCE_OF[id], trust: "internal" }, ctx);
        state.synced.add(r.key);
        items++;
      }
      state.lastSyncedAt = now();
      return { items };
    },

    async connect(id, ctx, records = []) {
      of(ctx).set(id, { records, synced: new Set() });
    },

    async disconnect(id, ctx) {
      of(ctx).delete(id);
    },
  };
}
