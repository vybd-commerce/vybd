import type { Ctx } from "./ctx";

/** Contracts for modules that start in Phase 1 or later. Phase 0 ships fakes for each (P0-17). */

// ---------- M5: tools and jobs ----------
// Instant tools register through defineTool() (tools.ts). Jobs keep a state machine; approving one is an Action.

export type JobStatus = "draft" | "quoted" | "approved" | "in_progress" | "delivered" | "accepted" | "cancelled" | "failed";

export interface JobService {
  quote(type: string, spec: Record<string, unknown>, ctx: Ctx): Promise<{ jobId: string; priceCents: number; etaDays: number }>;
  status(jobId: string, ctx: Ctx): Promise<JobStatus>;
}

// ---------- M6: connectors and ingestion ----------

export type ConnectorId = "shopify" | "google_drive" | "notion" | "stripe";

export interface ConnectorStatus {
  id: ConnectorId;
  connected: boolean;
  lastSyncedAt?: Date;
}

export interface ConnectorService {
  list(ctx: Ctx): Promise<ConnectorStatus[]>;
  /** Pulls data into M2 (restricted until reviewed). Writes back only through tools of class connector_write. */
  sync(id: ConnectorId, ctx: Ctx): Promise<{ items: number }>;
}

// ---------- M8: vybd-work bridge ----------

export interface WorkOrder {
  title: string;
  brief: string;
  /** Knowledge item ids the owner confirmed may be shared; only shareable items qualify. */
  sharedItemIds: string[];
  budgetCents: number;
}

export interface WorkBridge {
  /** Called by the runner after the post_gig action is approved. */
  postGig(order: WorkOrder, ctx: Ctx): Promise<{ gigId: string }>;
  /** Signed webhook from vybd-work; results go to M2 or the job. */
  handleWebhook(body: string, signature: string): Promise<void>;
}

// ---------- M9: billing ----------

export interface BillingService {
  balance(ctx: Ctx): Promise<{ credits: number }>;
  hasCredits(ctx: Ctx, credits: number): Promise<boolean>;
  /** Charges credits for metered usage or a purchase. Written to the credit ledger. */
  charge(ctx: Ctx, credits: number, reason: "usage" | "purchase", ref?: string): Promise<void>;
}

// ---------- M10: onboarding ----------

export type OnboardingStep = "name_brand" | "describe_idea" | "draft_brief" | "set_beliefs" | "connect_store" | "done";

export interface OnboardingService {
  nextStep(ctx: Ctx): Promise<OnboardingStep>;
  /** Established brands: ingest connected sources and draft the brief and beliefs for review. */
  draftFromSources(ctx: Ctx): Promise<{ actionId: string }>;
}
