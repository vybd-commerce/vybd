import type { Ctx, Trust, Visibility } from "./ctx";

/** M2: brand knowledge. search() filters by brand and viewer before anything reaches a model. */

/** Precedence when sources disagree, highest first. */
export const SOURCE_PRECEDENCE = ["brief", "beliefs", "product_record", "document", "note"] as const;
export type SourceKind = (typeof SOURCE_PRECEDENCE)[number];

export interface Citation {
  itemId: string;
  title: string;
  source: SourceKind;
  version: number;
}

export interface SearchHit {
  text: string;
  trust: Trust;
  visibility: Visibility;
  citation: Citation;
  score: number;
  stale?: boolean;
}

export interface Brief {
  version: number;
  /** Validated by M2's brief schema (src/lib/knowledge/brief.ts). */
  fields: Record<string, unknown>;
}

export interface KnowledgeService {
  getBrief(ctx: Ctx): Promise<Brief>;
  /** Hybrid search (keyword + vector, reranked), fitted to the token budget (default 5k). */
  search(query: string, ctx: Ctx, opts?: { limit?: number; budgetTokens?: number }): Promise<SearchHit[]>;
  /** Uploads and connector data start restricted until reviewed. */
  addKnowledge(
    item: { title: string; text: string; source: SourceKind; trust: Trust; visibility?: Visibility },
    ctx: Ctx,
  ): Promise<{ itemId: string }>;
  /** Moves a private memory item into brand knowledge. Always an Action (write_knowledge), so it needs approval. */
  promote(memoryItemId: string, ctx: Ctx): Promise<{ actionId: string }>;
}
