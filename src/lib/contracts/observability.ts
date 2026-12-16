import type { Actor, Ctx } from "./ctx";
import type { Verdict } from "./policy";

/** M0: audit (product record), events (live updates), traces (debugging) and the meter (cost). Kept apart on purpose. */

export interface AuditEntry {
  /** module.entity.verb, e.g. identity.brand.created, policy.action.approved */
  event: string;
  actor: Actor;
  runId?: string;
  actionId?: string;
  /** References, not content. */
  refs?: Record<string, unknown>;
}

/** Appends to the brand's append-only log, in the same transaction as the change. */
export type AuditWriter<Db = unknown> = (db: Db, ctx: Ctx, entry: AuditEntry) => Promise<void>;

export type EventName = `${string}.${string}.${string}`;

export interface DomainEvent<P = Record<string, unknown>> {
  name: EventName;
  brandId: string;
  actor: Actor;
  payload: P;
  at: string;
}

export interface EventBus<Db = unknown> {
  /** Queued in the caller's transaction and delivered only if it commits (Postgres NOTIFY), then to SSE subscribers. */
  emit(db: Db, event: Omit<DomainEvent, "at">): Promise<void>;
  subscribe(brandId: string, onEvent: (e: DomainEvent) => void): () => void;
}

/** How the span shows in the trace viewer: a whole run, a model call, a tool call, or anything else. */
export type SpanType = "agent" | "generation" | "tool" | "span";

/** Span attributes. References and numbers only: no brand content goes into traces in Phase 0. */
export interface SpanAttrs {
  brandId: string;
  principalId: string;
  type?: SpanType;
  runId?: string;
  conversationId?: string;
  surface?: string;
  actionClass?: string;
  /** Outcome of a tool call (done, pending_approval, blocked, failed, denied) or a run (done, failed). */
  status?: string;
  tainted?: boolean;
  promptVersion?: string;
  model?: string;
  tool?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
  verdict?: Verdict;
}

export interface Span {
  set(attrs: Partial<SpanAttrs>): void;
}

export interface Tracer {
  span<T>(name: string, attrs: SpanAttrs, fn: (span: Span) => Promise<T>): Promise<T>;
}

export type UsageKind = "model" | "tool" | "search" | "embedding";

export interface Usage {
  kind: UsageKind;
  runId?: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd: number;
}

export interface Meter {
  /** Records usage and its credit charge on the ledger. Returns the credits charged. */
  record(usage: Usage, ctx: Ctx): Promise<{ credits: number }>;
}
