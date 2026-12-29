/**
 * Copied from vybd-work contract/index.ts at d029a1b (branch a3-verify-window). Don't edit here: change it in
 * vybd-work by PR and copy it again (tests/work.test.ts checks this copy against our client).
 *
 * vybd-agent ⇄ vybd-work contract v1, as zod schemas. CONTRACT.md is the source of truth;
 * these types must match it. vybd-agent copies or imports this folder and runs a contract test.
 * `pnpm contract:gen` writes JSON Schema for every export in `jsonSchemas` into contract/json-schema/.
 */
import { z } from "zod";

const id = z.string().min(1);
const isoDate = z.iso.datetime({ offset: true });
const cents = z.number().int().nonnegative();
const json = z.record(z.string(), z.unknown());
const note = z.string().trim().min(1).max(4000);

// ---------- Shared ----------

export const BrandRef = z.object({ id, name: z.string().min(1) });
export type BrandRef = z.infer<typeof BrandRef>;

export const ContributorRef = z.object({
  id,
  displayName: z.string().min(1),
  scorecardUrl: z.string().url().optional(),
});
export type ContributorRef = z.infer<typeof ContributorRef>;

// ---------- §2 Identity ----------

export const IntrospectionResponse = z.union([
  z.object({
    active: z.literal(true),
    sub: id,
    scope: z.string(),
    exp: z.number().int(),
    email: z.string().optional(),
    name: z.string().optional(),
  }),
  z.object({ active: z.literal(false) }),
]);
export type IntrospectionResponse = z.infer<typeof IntrospectionResponse>;

// ---------- §3 States ----------

export const Duration = z.enum(["one_off", "ongoing"]);
export type Duration = z.infer<typeof Duration>;
export const Assignment = z.enum(["claim", "invite", "apply"]);
export type Assignment = z.infer<typeof Assignment>;
export const UnitType = z.enum(["task", "outcome", "request"]);

export const EngagementState = z.enum(["open", "active", "paused", "ended", "cancelled"]);
export type EngagementState = z.infer<typeof EngagementState>;
export const TaskState = z.enum(["open", "claimed", "submitted", "changes_requested", "accepted", "cancelled"]);
export type TaskState = z.infer<typeof TaskState>;
export const OutcomeState = z.enum(["reported", "verified", "disputed", "rejected"]);
export type OutcomeState = z.infer<typeof OutcomeState>;
export const RequestState = z.enum(["open", "fulfilled", "declined", "withdrawn"]);
export type RequestState = z.infer<typeof RequestState>;
export const ApplicationState = z.enum(["pending", "chosen", "declined", "withdrawn"]);
export type ApplicationState = z.infer<typeof ApplicationState>;
export const ChargeState = z.enum(["pending", "due", "paid", "failed", "void"]);

// ---------- §3.6 Pricing ----------

export const PricingLine = z.discriminatedUnion("model", [
  z.object({ model: z.literal("fixed"), amountCents: cents }),
  z.object({ model: z.literal("per_unit"), outcomeKind: z.string(), unitCents: cents }),
  z.object({ model: z.literal("commission"), outcomeKind: z.string(), pct: z.number().positive().max(100) }),
  z.object({ model: z.literal("retainer"), amountCents: cents, period: z.enum(["week", "month"]) }),
]);
export type PricingLine = z.infer<typeof PricingLine>;
export const Pricing = z.array(PricingLine).min(1);

// ---------- §4 API: vybd-agent → vybd-work ----------

export const OutcomeKind = z.object({
  key: z.string(),
  title: z.string(),
  detailsSchema: json,
  evidence: z.array(z.string()),
  // A details field that must be unique per engagement (e.g. invoiceNumber), so one result is never paid twice.
  uniqueKey: z.string().optional(),
});
export const RequestKind = z.object({ key: z.string(), title: z.string(), detailsSchema: json });

export const Template = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]*$/),
  title: z.string(),
  deliverable: z.string().optional(),
  duration: Duration,
  assignment: Assignment,
  units: z.array(UnitType).min(1),
  outcomeKinds: z.array(OutcomeKind),
  requestKinds: z.array(RequestKind),
  pricing: Pricing,
  feePct: z.number().min(0).max(100),
  specSchema: json,
  termsSchema: json,
  // One-off templates: what a submission's `result` must look like, and what the brand checks.
  resultSchema: json.optional(),
  reviewChecklist: z.array(z.string()).optional(),
  evidence: z.array(z.string()).optional(),
  claimWindowHours: z.number().int().positive().optional(),
  etaDays: z.number().int().positive().optional(),
  verifyWindowDays: z.number().int().positive().optional(),
  regions: z.array(z.string()),
});
export type Template = z.infer<typeof Template>;
export const TemplateList = z.array(Template);

export const CreateEngagement = z
  .object({
    jobId: z.uuid(),
    brand: BrandRef,
    postedBy: id,
    template: z.string().min(1),
    spec: json,
    terms: json.default({}),
    sharedContext: json.default({}),
    pricing: Pricing.optional(),
    prepaid: z.boolean().default(false),
    assignment: Assignment.optional(),
    invited: z.array(id).default([]),
    dueAt: isoDate.nullish(),
    endsAt: isoDate.nullish(),
  })
  .refine((o) => o.assignment !== "invite" || o.invited.length > 0, {
    message: "invite engagements need at least one contributor id",
    path: ["invited"],
  });
export type CreateEngagement = z.infer<typeof CreateEngagement>;
export const CreateEngagementResponse = z.object({ id, state: EngagementState, taskId: id.optional() });

export const Evidence = z.object({
  id,
  kind: z.string(),
  url: z.string().url(), // short-lived signed URL
  contentType: z.string().optional(),
  capturedAt: isoDate.optional(),
});

export const Submission = z.object({
  id,
  round: z.number().int().positive(),
  summary: z.string(),
  result: json,
  evidence: z.array(Evidence),
  submittedAt: isoDate,
  reviewNote: z.string().nullable(),
});

export const Claim = z.object({ contributor: ContributorRef, claimedAt: isoDate, expiresAt: isoDate });

export const Task = z.object({
  id,
  engagementId: id,
  title: z.string(),
  spec: json,
  state: TaskState,
  dueAt: isoDate.nullable(),
  claim: Claim.nullable(),
  submission: Submission.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type Task = z.infer<typeof Task>;

export const Outcome = z.object({
  id,
  kind: z.string(),
  state: OutcomeState,
  occurredAt: isoDate,
  valueCents: cents.nullable(),
  quantity: z.number().int().nonnegative().nullable(),
  summary: z.string(),
  details: json,
  evidence: z.array(Evidence),
  note: z.string().nullable(),
  reportedAt: isoDate,
});

export const WorkRequest = z.object({
  id,
  kind: z.string(),
  state: RequestState,
  message: z.string(),
  details: json,
  response: z.string().nullable(),
  createdAt: isoDate,
});

export const Application = z.object({
  id,
  contributor: ContributorRef,
  pitch: z.string(),
  state: ApplicationState,
  createdAt: isoDate,
});

export const Engagement = z.object({
  id,
  jobId: z.uuid(),
  brand: BrandRef,
  template: z.string(),
  duration: Duration,
  assignment: Assignment,
  state: EngagementState,
  spec: json,
  terms: json,
  sharedContext: json,
  pricing: Pricing,
  prepaid: z.boolean(),
  invited: z.array(id),
  contributor: ContributorRef.nullable(),
  endsAt: isoDate.nullable(),
  tasks: z.array(Task),
  outcomes: z.array(Outcome),
  requests: z.array(WorkRequest),
  applications: z.array(Application),
  money: z.object({ owedCents: cents, chargedCents: cents, paidCents: cents }),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type Engagement = z.infer<typeof Engagement>;

export const Reason = z.object({ reason: z.string().trim().min(1).max(2000) });
export const Assign = z.object({ applicationId: id });
export const PostTask = z.object({ title: z.string().trim().min(1).max(200), spec: json, pricing: Pricing.optional(), dueAt: isoDate.nullish() });

export const Review = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("accept") }),
  z.object({ decision: z.literal("changes"), note }),
]);
export type Review = z.infer<typeof Review>;

export const Verify = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("verify"), valueCents: cents.optional() }),
  z.object({ decision: z.literal("dispute"), note }),
  z.object({ decision: z.literal("reject"), note }),
]);
export type Verify = z.infer<typeof Verify>;

export const Respond = z.object({ decision: z.enum(["fulfilled", "declined"]), note: z.string().trim().max(4000).optional() });
export type Respond = z.infer<typeof Respond>;

export const ChargePaid = z.object({ paymentRef: z.string().min(1), paidAt: isoDate });
export const ChargeFailed = z.object({ reason: z.string().min(1), willRetry: z.boolean() });

export const StateResponse = z.object({ state: z.string() });

export const PartnerQuery = z.object({
  service: z.string().optional(),
  category: z.string().optional(),
  region: z.string().optional(),
});

export const Scorecard = z.object({
  tasksCompleted: z.number().int().nonnegative(),
  acceptanceRate: z.number().min(0).max(1).nullable(),
  changesRequestedRate: z.number().min(0).max(1).nullable(),
  medianTurnaroundHours: z.number().nonnegative().nullable(),
  outcomesVerified: z.number().int().nonnegative(),
  verifiedRate: z.number().min(0).max(1).nullable(),
});

export const Partner = z.object({
  id,
  displayName: z.string(),
  company: z.string().nullable(),
  services: z.array(z.string()),
  categories: z.array(z.string()),
  regions: z.array(z.string()),
  website: z.string().url().nullable(),
  description: z.string().nullable(),
  scorecard: Scorecard,
});
export const PartnerList = z.array(Partner);

export const Intro = z.object({
  brand: BrandRef,
  partnerId: id,
  message: z.string().trim().min(1).max(4000),
  template: z.string().min(1),
  jobId: z.uuid().optional(),
});

// ---------- §5 Webhooks: vybd-work → vybd-agent ----------

export const WebhookEventName = z.enum([
  "engagement.application_received",
  "engagement.assigned",
  "engagement.paused",
  "engagement.resumed",
  "engagement.ended",
  "engagement.cancelled",
  "task.claimed",
  "task.released",
  "task.expired",
  "task.submitted",
  "task.accepted",
  "task.changes_requested",
  "task.cancelled",
  "outcome.reported",
  "outcome.amended",
  "outcome.verified",
  "outcome.disputed",
  "outcome.rejected",
  "outcome.verify_overdue",
  "request.opened",
  "request.withdrawn",
  "charge.due",
]);
export type WebhookEventName = z.infer<typeof WebhookEventName>;

export const WebhookEvent = z.object({
  event: WebhookEventName,
  engagementId: id,
  jobId: z.uuid(),
  at: isoDate,
  engagement: z.object({ state: EngagementState }),
  contributor: ContributorRef.optional(),
  application: z.object({ id, pitch: z.string() }).optional(),
  task: z
    .object({
      id,
      state: TaskState,
      title: z.string(),
      submission: z.object({ summary: z.string(), evidenceCount: z.number().int().nonnegative() }).optional(),
    })
    .optional(),
  outcome: z
    .object({ id, kind: z.string(), state: OutcomeState, valueCents: cents.nullable(), quantity: z.number().int().nullable(), summary: z.string() })
    .optional(),
  request: z.object({ id, kind: z.string(), state: RequestState, message: z.string() }).optional(),
  charge: z
    .object({
      id,
      amountCents: cents,
      currency: z.string().length(3),
      lines: z.array(z.object({ description: z.string(), amountCents: cents })),
      dueAt: isoDate,
    })
    .optional(),
});
export type WebhookEvent = z.infer<typeof WebhookEvent>;

export const WEBHOOK_HEADERS = {
  event: "X-Vybd-Event",
  delivery: "X-Vybd-Delivery",
  signature: "X-Vybd-Signature",
} as const;
export const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

// ---------- §6 Errors ----------

export const ErrorCode = z.enum([
  "invalid",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "invalid_state",
  "claim_conflict",
  "schema_mismatch",
  "term_violation",
  "unavailable",
  "internal",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ErrorBody = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
export type ErrorBody = z.infer<typeof ErrorBody>;

/** Every schema that gets a JSON Schema file, keyed by file name. */
export const jsonSchemas = {
  IntrospectionResponse,
  Template,
  TemplateList,
  CreateEngagement,
  CreateEngagementResponse,
  Engagement,
  Task,
  Outcome,
  WorkRequest,
  Application,
  PostTask,
  Assign,
  Reason,
  Review,
  Verify,
  Respond,
  ChargePaid,
  ChargeFailed,
  StateResponse,
  PartnerQuery,
  Partner,
  PartnerList,
  Intro,
  WebhookEvent,
  ErrorBody,
} as const;
