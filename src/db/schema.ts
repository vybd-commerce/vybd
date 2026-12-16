import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
// Relative import: drizzle-kit loads this file without the @/ alias.
import {
  ACTION_CLASSES,
  ACTOR_KINDS,
  MEMBER_ROLES,
  RUN_STATUSES,
  SURFACES,
  VERDICTS,
  VISIBILITIES,
} from "../lib/contracts";
import type { AdapterAccountType } from "next-auth/adapters";

export const userRole = pgEnum("user_role", ["user", "operator"]);
export const brandStage = pgEnum("brand_stage", ["shape", "validate", "source", "launch", "sell"]);
export const memberRole = pgEnum("member_role", MEMBER_ROLES);
export const agentKind = pgEnum("agent_kind", ["brand", "personal"]);
export const actorKind = pgEnum("actor_kind", ACTOR_KINDS);
export const surface = pgEnum("surface", SURFACES);
export const visibility = pgEnum("visibility", VISIBILITIES);
export const briefSource = pgEnum("brief_source", ["user_edit", "chat", "mcp", "agent", "job"]);
export const messageRole = pgEnum("message_role", ["user", "assistant", "system", "operator"]);
export const runStatus = pgEnum("run_status", RUN_STATUSES);
export const stepKind = pgEnum("step_kind", ["model_call", "tool_call"]);
export const actionClass = pgEnum("action_class", ACTION_CLASSES);
export const verdict = pgEnum("verdict", VERDICTS);
export const actionStatus = pgEnum("action_status", [
  "pending_approval",
  "approved",
  "rejected",
  "expired",
  "blocked",
  "executed",
  "failed",
]);
export const approvalDecision = pgEnum("approval_decision", ["pending", "approved", "rejected", "expired"]);
export const beliefKind = pgEnum("belief_kind", ["voice", "value", "rule"]);
export const usageKind = pgEnum("usage_kind", ["model", "tool", "search", "embedding"]);
export const ledgerReason = pgEnum("ledger_reason", ["grant", "purchase", "usage", "refund", "adjustment"]);

// ---------- Auth.js (ported from vybd-agent) ----------

export const users = pgTable("users", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  name: text("name"),
  email: text("email").unique(),
  emailVerified: timestamp("email_verified", { mode: "date" }),
  image: text("image"),
  role: userRole("role").notNull().default("user"),
  authProvider: text("auth_provider"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const accounts = pgTable(
  "accounts",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").$type<AdapterAccountType>().notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: text("token_type"),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: text("session_state"),
  },
  (t) => [primaryKey({ columns: [t.provider, t.providerAccountId] })],
);

export const sessions = pgTable("sessions", {
  sessionToken: text("session_token").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expires: timestamp("expires", { mode: "date" }).notNull(),
});

export const verificationTokens = pgTable(
  "verification_tokens",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { mode: "date" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.identifier, t.token] })],
);

// ---------- Brand tables ----------
// Every table below carries brand_id and is protected by row-level security (drizzle/0001_rls.sql):
// rows are visible only inside withBrand() (src/lib/core/tenant.ts), which sets app.brand_id per transaction.

const userRef = (name: string) => text(name).references(() => users.id, { onDelete: "set null" });
const created = () => timestamp("created_at").notNull().defaultNow();

export const brands = pgTable("brands", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  stage: brandStage("stage").notNull().default("shape"),
  plan: text("plan").notNull().default("free"),
  createdBy: userRef("created_by"),
  createdAt: created(),
});

const brandId = () =>
  uuid("brand_id")
    .notNull()
    .references(() => brands.id, { onDelete: "cascade" });

export const members = pgTable(
  "members",
  {
    brandId: brandId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: memberRole("role").notNull().default("member"),
    jobTitle: text("job_title"),
    backupApproverId: userRef("backup_approver_id"),
    joinedAt: timestamp("joined_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.brandId, t.userId] }), index("members_user_idx").on(t.userId)],
);

/** Reusable invite link. The token is stored hashed. */
export const invites = pgTable(
  "invites",
  {
    tokenHash: text("token_hash").primaryKey(),
    brandId: brandId(),
    role: memberRole("role").notNull().default("member"),
    createdBy: userRef("created_by"),
    expiresAt: timestamp("expires_at").notNull(),
    revokedAt: timestamp("revoked_at"),
    createdAt: created(),
  },
  (t) => [index("invites_brand_idx").on(t.brandId)],
);

export const agents = pgTable(
  "agents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    kind: agentKind("kind").notNull(),
    // The member a personal agent works for. Null for the brand agent.
    ownerId: userRef("owner_id"),
    name: text("name").notNull(),
    roleTemplate: text("role_template"),
    enabledTools: text("enabled_tools").array().notNull().default([]),
    promptVersion: text("prompt_version").notNull().default("v0"),
    createdAt: created(),
  },
  (t) => [
    index("agents_brand_idx").on(t.brandId),
    uniqueIndex("agents_one_brand_agent_idx").on(t.brandId).where(sql`kind = 'brand'`),
    uniqueIndex("agents_one_personal_agent_idx").on(t.brandId, t.ownerId).where(sql`kind = 'personal'`),
  ],
);

/** The brief, one row per version (pattern from vybd-agent). */
export const briefVersions = pgTable(
  "brief_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    version: integer("version").notNull(),
    fields: jsonb("fields").$type<Record<string, unknown>>().notNull().default({}),
    source: briefSource("source").notNull(),
    authorId: userRef("author_id"),
    // The approved Action that produced this version, when an agent proposed it.
    actionId: uuid("action_id"),
    createdAt: created(),
  },
  (t) => [uniqueIndex("brief_versions_brand_version_idx").on(t.brandId, t.version)],
);

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "set null" }),
    surface: surface("surface").notNull().default("web"),
    startedBy: userRef("started_by"),
    createdAt: created(),
  },
  (t) => [index("conversations_brand_idx").on(t.brandId)],
);

/** One durable agent run. DBOS keeps its own step state; this row is what the product reads. */
export const runs = pgTable(
  "runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
    // The accountable human: the requester, or the schedule's owner.
    principalId: text("principal_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    surface: surface("surface").notNull(),
    status: runStatus("status").notNull().default("running"),
    // Set by the runtime once the run has read external content. Writes in a tainted run go to ask.
    tainted: boolean("tainted").notNull().default(false),
    sourcesSeen: text("sources_seen").array().notNull().default([]),
    parentRunId: uuid("parent_run_id"),
    depth: integer("depth").notNull().default(0),
    promptVersion: text("prompt_version"),
    // What the model sees for this run (system prompt, tools, messages incl. thinking blocks), append-only.
    // Kept here, under row-level security, never in DBOS's tables. Shape: src/lib/runtime/transcript.ts.
    transcript: jsonb("transcript").$type<Record<string, unknown>>(),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
    error: text("error"),
    createdAt: created(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    finishedAt: timestamp("finished_at"),
  },
  (t) => [index("runs_brand_idx").on(t.brandId, t.createdAt), index("runs_status_idx").on(t.status)],
);

export const runSteps = pgTable(
  "run_steps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    kind: stepKind("kind").notNull(),
    name: text("name").notNull(),
    // References and summaries only; full content lives in traces, which follow visibility rules.
    summary: jsonb("summary").$type<Record<string, unknown>>().notNull().default({}),
    actionId: uuid("action_id"),
    startedAt: timestamp("started_at").notNull().defaultNow(),
    finishedAt: timestamp("finished_at"),
  },
  (t) => [uniqueIndex("run_steps_run_seq_idx").on(t.runId, t.seq)],
);

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: messageRole("role").notNull(),
    authorId: userRef("author_id"),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    content: text("content").notNull().default(""),
    // The strictest visibility of the inputs that produced it (system-main rule 7).
    visibility: visibility("visibility").notNull().default("brand"),
    createdAt: created(),
  },
  (t) => [index("messages_conversation_idx").on(t.conversationId, t.createdAt)],
);

/** Every proposed change: the one write path (tool → evaluate → run → audit → emit). */
export const actions = pgTable(
  "actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    principalId: text("principal_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    actorKind: actorKind("actor_kind").notNull(),
    actorId: text("actor_id").notNull(),
    surface: surface("surface").notNull(),
    tool: text("tool").notNull(),
    actionClass: actionClass("action_class").notNull(),
    input: jsonb("input").$type<Record<string, unknown>>().notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    estCredits: numeric("est_credits", { precision: 14, scale: 4 }).notNull().default("0"),
    verdict: verdict("verdict").notNull(),
    reasons: text("reasons").array().notNull().default([]),
    status: actionStatus("status").notNull(),
    result: jsonb("result").$type<Record<string, unknown>>(),
    error: text("error"),
    createdAt: created(),
    executedAt: timestamp("executed_at"),
  },
  (t) => [
    uniqueIndex("actions_idempotency_idx").on(t.brandId, t.idempotencyKey),
    index("actions_brand_status_idx").on(t.brandId, t.status),
  ],
);

export const approvals = pgTable(
  "approvals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    actionId: uuid("action_id")
      .notNull()
      .unique()
      .references(() => actions.id, { onDelete: "cascade" }),
    decision: approvalDecision("decision").notNull().default("pending"),
    approverId: userRef("approver_id"),
    backupApproverId: userRef("backup_approver_id"),
    note: text("note"),
    expiresAt: timestamp("expires_at").notNull(),
    decidedAt: timestamp("decided_at"),
    createdAt: created(),
  },
  (t) => [index("approvals_brand_decision_idx").on(t.brandId, t.decision)],
);

/** Brand overrides of the default policies. Versioned: a change inserts a new row. */
export const policies = pgTable(
  "policies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    actionClass: actionClass("action_class").notNull(),
    mode: verdict("mode").notNull(),
    limits: jsonb("limits").$type<Record<string, unknown>>().notNull().default({}),
    version: integer("version").notNull(),
    createdBy: userRef("created_by"),
    createdAt: created(),
  },
  (t) => [uniqueIndex("policies_brand_class_version_idx").on(t.brandId, t.actionClass, t.version)],
);

/**
 * Voice, values and hard rules. A rule with a deterministic `check` can block actions (policy/rules.ts);
 * judged ones (voice, values) only flag. Versioned: an edit inserts a new row and deactivates the old one.
 */
export const beliefs = pgTable(
  "beliefs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    kind: beliefKind("kind").notNull(),
    text: text("text").notNull(),
    check: jsonb("check").$type<Record<string, unknown>>(),
    version: integer("version").notNull().default(1),
    active: boolean("active").notNull().default(true),
    createdBy: userRef("created_by"),
    createdAt: created(),
  },
  (t) => [index("beliefs_brand_idx").on(t.brandId, t.kind)],
);

/** Append-only (the app role may only insert and read). References, not content. */
export const auditEvents = pgTable(
  "audit_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    brandId: brandId(),
    principalId: text("principal_id"),
    actorKind: actorKind("actor_kind").notNull(),
    actorId: text("actor_id").notNull(),
    // module.entity.verb, e.g. identity.brand.created, policy.action.approved
    event: text("event").notNull(),
    runId: uuid("run_id"),
    actionId: uuid("action_id"),
    refs: jsonb("refs").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: created(),
  },
  (t) => [index("audit_events_brand_idx").on(t.brandId, t.createdAt)],
);

export const usageEvents = pgTable(
  "usage_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    kind: usageKind("kind").notNull(),
    model: text("model"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
    credits: numeric("credits", { precision: 14, scale: 4 }).notNull().default("0"),
    createdAt: created(),
  },
  (t) => [index("usage_events_brand_idx").on(t.brandId, t.createdAt)],
);

export const creditLedger = pgTable(
  "credit_ledger",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    delta: numeric("delta", { precision: 14, scale: 4 }).notNull(),
    reason: ledgerReason("reason").notNull(),
    usageEventId: uuid("usage_event_id").references(() => usageEvents.id, { onDelete: "set null" }),
    note: text("note"),
    createdAt: created(),
  },
  (t) => [index("credit_ledger_brand_idx").on(t.brandId, t.createdAt)],
);

// ---------- MCP OAuth (ported from vybd-agent) ----------

export const oauthClients = pgTable("oauth_clients", {
  id: text("id").primaryKey(),
  name: text("name"),
  redirectUris: text("redirect_uris").array().notNull(),
  // Null for public clients (PKCE only). Confidential clients get a secret at registration.
  secretHash: text("secret_hash"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const oauthCodes = pgTable("oauth_codes", {
  code: text("code").primaryKey(),
  clientId: text("client_id")
    .notNull()
    .references(() => oauthClients.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  scope: text("scope"),
  resource: text("resource"),
  expiresAt: timestamp("expires_at").notNull(),
});

export const oauthTokens = pgTable("oauth_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  accessTokenHash: text("access_token_hash").notNull().unique(),
  refreshTokenHash: text("refresh_token_hash").unique(),
  clientId: text("client_id")
    .notNull()
    .references(() => oauthClients.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  scope: text("scope"),
  expiresAt: timestamp("expires_at").notNull(),
  revokedAt: timestamp("revoked_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ---------- Rate limits (see src/lib/core/rate-limit.ts) ----------

export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: timestamp("window_start").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] })],
);
