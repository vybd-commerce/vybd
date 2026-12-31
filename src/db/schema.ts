import {
  bigserial,
  boolean,
  customType,
  date,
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
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
// Relative import: drizzle-kit loads this file without the @/ alias.
import {
  ACTION_CLASSES,
  ACTOR_KINDS,
  MEMBER_ROLES,
  RUN_STATUSES,
  SURFACES,
  TRUST_LEVELS,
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
export const trustLevel = pgEnum("trust_level", TRUST_LEVELS);
/** What a knowledge item is. The brief and beliefs have their own versioned tables; product records come later. */
export const knowledgeKind = pgEnum("knowledge_kind", ["document", "note"]);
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

/**
 * A business: the top level an account works on. It holds one or more brands, a team and, once linked, its brain
 * space (the `biz_…` id the WhatsApp bot writes to). Protected by row-level security (drizzle/0033_businesses.sql):
 * a person sees the businesses they belong to, and inside a brand, that brand's business.
 */
export const businesses = pgTable("businesses", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  /** The business's space in the brain service, once linked. */
  brainSpaceId: text("brain_space_id").unique(),
  createdBy: userRef("created_by"),
  createdAt: created(),
});

/**
 * The business's team. Joining a business adds the person to each of its brands (members), so brand row-level
 * security stays the one source of brand access.
 */
export const businessMembers = pgTable(
  "business_members",
  {
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: memberRole("role").notNull().default("member"),
    joinedAt: timestamp("joined_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.businessId, t.userId] }), index("business_members_user_idx").on(t.userId)],
);

export const brands = pgTable("brands", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id")
    .notNull()
    .references(() => businesses.id, { onDelete: "restrict" }),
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
    joinedAt: timestamp("joined_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.brandId, t.userId] }), index("members_user_idx").on(t.userId)],
);

/**
 * An invite to join a brand, sent by email from the Team page. The token is stored hashed; the link works once, for
 * the invited address only, until it expires or is revoked. Joining goes through accept_invite() (migration 0020).
 */
export const invites = pgTable(
  "invites",
  {
    tokenHash: text("token_hash").primaryKey(),
    id: uuid("id").notNull().unique().defaultRandom(),
    brandId: brandId(),
    email: text("email"),
    /** The brand's one reusable link: no address, members only, never "used". Reset or expiry ends it. */
    shared: boolean("shared").notNull().default(false),
    role: memberRole("role").notNull().default("member"),
    createdBy: userRef("created_by"),
    expiresAt: timestamp("expires_at").notNull(),
    revokedAt: timestamp("revoked_at"),
    acceptedAt: timestamp("accepted_at"),
    acceptedBy: userRef("accepted_by"),
    createdAt: created(),
  },
  (t) => [
    index("invites_brand_idx").on(t.brandId),
    uniqueIndex("invites_shared_live_idx").on(t.brandId).where(sql`${t.shared} and ${t.revokedAt} is null`),
  ],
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

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/**
 * M2 brand knowledge: one row per item, pointing at its current version. Visibility is restricted, brand or
 * shareable here; private items are personal memory (M4). Restricted items are seen by the roles listed, or
 * by owners and admins when none are (canSee in lib/identity, mirrored in the search SQL).
 */
export const knowledgeItems = pgTable(
  "knowledge_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    kind: knowledgeKind("kind").notNull().default("document"),
    title: text("title").notNull(),
    /** Where it came from, in words or a link: "call with the wick supplier", a URL, a file name. */
    origin: text("origin"),
    trust: trustLevel("trust").notNull().default("internal"),
    visibility: visibility("visibility").notNull().default("brand"),
    roles: memberRole("roles").array(),
    version: integer("version").notNull().default(1),
    /** The newer item that replaces this one (this season's price list). Kept for history; search leaves it out. */
    replacedBy: uuid("replaced_by").references((): AnyPgColumn => knowledgeItems.id, { onDelete: "set null" }),
    /** When to check it again (a price list's end date). Past it, the item is flagged as possibly out of date. */
    checkBy: date("check_by", { mode: "string" }),
    /** The last time its content changed or someone confirmed it still holds. */
    confirmedAt: timestamp("confirmed_at").notNull().defaultNow(),
    createdBy: userRef("created_by"),
    createdAt: created(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("knowledge_items_brand_idx").on(t.brandId, t.updatedAt), index("knowledge_items_replaced_by_idx").on(t.replacedBy)],
);

/** Every version of every item, kept for history. Deleting an item deletes its versions and chunks. */
export const knowledgeVersions = pgTable(
  "knowledge_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => knowledgeItems.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    title: text("title").notNull(),
    text: text("text").notNull(),
    origin: text("origin"),
    authorId: userRef("author_id"),
    /** The Action that wrote this version (an approved request, or the owner's own edit). */
    actionId: uuid("action_id"),
    createdAt: created(),
  },
  (t) => [uniqueIndex("knowledge_versions_item_version_idx").on(t.itemId, t.version)],
);

/**
 * An uploaded file and the item made from its text. The bytes live in storage (core/storage.ts) under
 * storage_key. item_id is empty while the upload waits for the owner's approval; deleting the item deletes this.
 */
export const knowledgeFiles = pgTable(
  "knowledge_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    itemId: uuid("item_id").references(() => knowledgeItems.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    /** Characters of text pulled out of the file. */
    textChars: integer("text_chars").notNull(),
    createdBy: userRef("created_by"),
    createdAt: created(),
  },
  (t) => [index("knowledge_files_item_idx").on(t.itemId), index("knowledge_files_brand_idx").on(t.brandId, t.createdAt)],
);

export const productStatus = pgEnum("product_status", ["active", "draft", "archived"]);
export const weightUnit = pgEnum("weight_unit", ["g", "kg", "oz", "lb"]);

/**
 * Product records (M2), shaped like Shopify's so a Shopify import maps field for field: a product with up to
 * three option names (Size, Scent) and one row per variant (a combination of option values) with its own SKU,
 * price and stock. Money is numeric, never floating point. `source` and `external_id` say where a record came
 * from (manual, or a Shopify product id) so a later sync updates instead of duplicating.
 */
export const products = pgTable(
  "products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    title: text("title").notNull(),
    /** URL-safe name, unique within the brand (Shopify's handle). */
    handle: text("handle").notNull(),
    description: text("description").notNull().default(""),
    vendor: text("vendor"),
    productType: text("product_type"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    status: productStatus("status").notNull().default("active"),
    /** Option names in order, at most three, e.g. ["Size", "Scent"]. Each variant has a value for each. */
    options: text("options").array().notNull().default(sql`'{}'::text[]`),
    /** ISO 4217 code for every price on this product. */
    currency: text("currency").notNull().default("USD"),
    source: text("source").notNull().default("manual"),
    externalId: text("external_id"),
    version: integer("version").notNull().default(1),
    createdBy: userRef("created_by"),
    createdAt: created(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("products_brand_handle_idx").on(t.brandId, t.handle),
    uniqueIndex("products_brand_external_idx").on(t.brandId, t.source, t.externalId).where(sql`external_id is not null`),
    index("products_brand_updated_idx").on(t.brandId, t.updatedAt),
  ],
);

export const productVariants = pgTable(
  "product_variants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    /** The option values joined, e.g. "8 oz / Oak"; "Default" for a product without options. */
    title: text("title").notNull(),
    option1: text("option1"),
    option2: text("option2"),
    option3: text("option3"),
    sku: text("sku"),
    barcode: text("barcode"),
    price: numeric("price", { precision: 12, scale: 2 }).notNull(),
    compareAtPrice: numeric("compare_at_price", { precision: 12, scale: 2 }),
    /** What one unit costs the brand. Shown only to roles that see restricted knowledge (owner, admin). */
    cost: numeric("cost", { precision: 12, scale: 2 }),
    /** Units in stock; null when not tracked. */
    inventoryQuantity: integer("inventory_quantity"),
    weight: numeric("weight", { precision: 10, scale: 3 }),
    weightUnit: weightUnit("weight_unit"),
    externalId: text("external_id"),
  },
  (t) => [
    index("product_variants_product_idx").on(t.productId, t.position),
    uniqueIndex("product_variants_brand_sku_idx").on(t.brandId, t.sku).where(sql`sku is not null`),
  ],
);

/**
 * The brand's suppliers: who makes or sells it what. Procurement details (contact, terms, costs) are shown only to
 * roles that see restricted knowledge (owner, admin). The brand's "banned supplier" hard rules apply by name.
 */
export const suppliers = pgTable(
  "suppliers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    name: text("name").notNull(),
    /** Who to talk to and how: a person, an email, a phone number. */
    contact: text("contact"),
    website: text("website"),
    /** Where it ships from. */
    location: text("location"),
    /** Days from order to delivery, typically. */
    leadTimeDays: integer("lead_time_days"),
    /** Smallest order it accepts, in units. */
    minOrderQuantity: integer("min_order_quantity"),
    /** The currency its prices are in. */
    currency: text("currency").notNull().default("USD"),
    notes: text("notes").notNull().default(""),
    version: integer("version").notNull().default(1),
    createdBy: userRef("created_by"),
    createdAt: created(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("suppliers_brand_name_idx").on(t.brandId, sql`lower(${t.name})`)],
);

/** Which suppliers supply a product variant, with the supplier's own code and unit cost. Rewritten with the variant. */
export const variantSuppliers = pgTable(
  "variant_suppliers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "cascade" }),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id, { onDelete: "cascade" }),
    /** First is the main supplier. */
    position: integer("position").notNull(),
    /** The supplier's code for it. */
    supplierSku: text("supplier_sku"),
    /** What the supplier charges for one unit, in the supplier's currency. */
    unitCost: numeric("unit_cost", { precision: 12, scale: 2 }),
  },
  (t) => [uniqueIndex("variant_suppliers_variant_supplier_idx").on(t.variantId, t.supplierId), index("variant_suppliers_supplier_idx").on(t.supplierId)],
);

/** Every version of every product, as a snapshot, for history. */
export const productVersions = pgTable(
  "product_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    snapshot: jsonb("snapshot").notNull(),
    authorId: userRef("author_id"),
    actionId: uuid("action_id"),
    createdAt: created(),
  },
  (t) => [uniqueIndex("product_versions_product_version_idx").on(t.productId, t.version)],
);

/** The current version of each item, cut into passages for full-text search. Rebuilt when an item changes. */
export const knowledgeChunks = pgTable(
  "knowledge_chunks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => knowledgeItems.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    ordinal: integer("ordinal").notNull(),
    /** The item's title, repeated on each passage so a title match ranks above a match in the body. */
    title: text("title").notNull(),
    text: text("text").notNull(),
    tsv: tsvector("tsv")
      .notNull()
      .generatedAlwaysAs(sql`setweight(to_tsvector('english', title), 'A') || to_tsvector('english', text)`),
  },
  (t) => [index("knowledge_chunks_item_idx").on(t.itemId), index("knowledge_chunks_tsv_idx").using("gin", t.tsv)],
);

/**
 * M4: one person's private memory in a brand: notes they (or their own Claude) keep for later. Row-level security
 * shows a row only to the person it belongs to, not even to the owner (migration 0021). Sharing one with the brand
 * is a knowledge request the owner approves (promote_memory); promoted_item_id then points at the item made from it.
 */
export const memories = pgTable(
  "memories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title"),
    text: text("text").notNull(),
    /** Saved by the person by hand, or by their own AI (Claude over MCP). */
    savedBy: actorKind("saved_by").notNull().default("person"),
    promotedItemId: uuid("promoted_item_id").references(() => knowledgeItems.id, { onDelete: "set null" }),
    promotedAt: timestamp("promoted_at"),
    tsv: tsvector("tsv")
      .notNull()
      .generatedAlwaysAs(
        sql`setweight(to_tsvector('english', coalesce(title, '')), 'A') || to_tsvector('english', text)`,
      ),
    createdAt: created(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("memories_owner_idx").on(t.brandId, t.userId, t.updatedAt), index("memories_tsv_idx").using("gin", t.tsv)],
);

export const taskStatus = pgEnum("task_status", ["open", "done", "cancelled"]);

/**
 * M4: tasks. A task is on one person's list (assignee_id) and was given by someone (created_by), often the same
 * person. Only the people on a task see it (row-level security, migration 0021). A task handed on from another
 * points at it (parent_id); depth counts the hand-offs, at most MAX_DELEGATION_DEPTH.
 */
/**
 * Lanes: the brand's work split into areas (positioning, research, …) that one teammate owns at a time. The lane
 * and its owner are seen by the whole team; the tasks in it stay private to the people on each task, and the team
 * sees only how many are open and done (lane_task_counts(), migration 0036). Every brand starts with DEFAULT_LANES.
 */
export const lanes = pgTable(
  "lanes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    key: text("key").notNull(),
    title: text("title").notNull(),
    /** Null while nobody has claimed the lane. */
    ownerId: userRef("owner_id"),
    position: integer("position").notNull().default(0),
    createdAt: created(),
  },
  (t) => [uniqueIndex("lanes_brand_key_idx").on(t.brandId, t.key)],
);

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    title: text("title").notNull(),
    notes: text("notes").notNull().default(""),
    status: taskStatus("status").notNull().default("open"),
    createdBy: userRef("created_by"),
    assigneeId: userRef("assignee_id"),
    /** Made by the person by hand, or by their own AI. */
    createdVia: actorKind("created_via").notNull().default("person"),
    dueOn: date("due_on", { mode: "string" }),
    parentId: uuid("parent_id").references((): AnyPgColumn => tasks.id, { onDelete: "set null" }),
    /** The lane this task is part of, if any. */
    laneId: uuid("lane_id").references(() => lanes.id, { onDelete: "set null" }),
    depth: integer("depth").notNull().default(0),
    version: integer("version").notNull().default(1),
    doneAt: timestamp("done_at"),
    createdAt: created(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("tasks_assignee_idx").on(t.brandId, t.assigneeId, t.status),
    index("tasks_creator_idx").on(t.brandId, t.createdBy, t.status),
    index("tasks_parent_idx").on(t.parentId),
    index("tasks_lane_idx").on(t.brandId, t.laneId, t.status),
  ],
);

/**
 * M4 research: a person's research claims, one fact each, saved by them or their own Claude. Private to that person
 * (row-level security, migration 0022), like their memory. A claim reaches the brand only through check_research
 * and propose_to_brain, which the owner approves claim by claim.
 */
export const researchClaims = pgTable(
  "research_claims",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Which kind of research: competitors for now. */
    kind: text("kind").notNull(),
    /** What the claim is about, e.g. the competitor's name. */
    subject: text("subject").notNull(),
    /** Which fact it is, e.g. price or positioning. */
    field: text("field").notNull(),
    claim: text("claim").notNull(),
    sourceUrl: text("source_url"),
    /** The exact words on the source page that support the claim. */
    quote: text("quote"),
    sourceDate: date("source_date", { mode: "string" }),
    /** The brand question it helps answer. */
    question: text("question"),
    savedBy: actorKind("saved_by").notNull().default("person"),
    /** The last check_research result (see src/lib/research/checks.ts). */
    check: jsonb("check").$type<Record<string, unknown>>(),
    checkedAt: timestamp("checked_at"),
    createdAt: created(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("research_claims_owner_idx").on(t.brandId, t.userId, t.kind, t.createdAt)],
);

/**
 * A teammate's second look at a propose_to_brain request, before the owner decides: which of its flagged claims
 * (prices, single-source claims, clashes with the brain) they struck. One per request; never the proposer or the owner.
 */
export const researchReviews = pgTable(
  "research_reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    actionId: uuid("action_id")
      .notNull()
      .references(() => actions.id, { onDelete: "cascade" }),
    reviewerId: userRef("reviewer_id"),
    /** Positions (from 0) in the request's claims that the reviewer struck. */
    struck: jsonb("struck").$type<number[]>().notNull().default([]),
    createdAt: created(),
  },
  (t) => [uniqueIndex("research_reviews_action_idx").on(t.actionId)],
);

/**
 * M4 brainstorms: one person's round of ideas on one topic (names, products, angles, taglines). Private to that person
 * until they share it from the web; then the whole team can read it (row-level security, migration 0026). Even the
 * owner can't see an unshared brainstorm.
 */
export const brainstorms = pgTable(
  "brainstorms",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    topic: text("topic").notNull(),
    sharedAt: timestamp("shared_at"),
    createdAt: created(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("brainstorms_owner_idx").on(t.brandId, t.userId, t.updatedAt)],
);

export const ideas = pgTable(
  "ideas",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    brainstormId: uuid("brainstorm_id")
      .notNull()
      .references(() => brainstorms.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    why: text("why"),
    /** Product ideas: the price it would sell at, in cents, checked against the price floor. */
    priceCents: integer("price_cents"),
    /** Claude's own scores against the brief, 1 to 5: fit (the customer and positioning), fresh (unlike rivals), clear. */
    scores: jsonb("scores").$type<{ fit: number; fresh: number; clear: number }>(),
    /** What our server noticed but didn't block, e.g. a name a competitor already uses. */
    flags: jsonb("flags").$type<string[]>().notNull().default([]),
    shortlisted: boolean("shortlisted").notNull().default(false),
    savedBy: actorKind("saved_by").notNull().default("agent"),
    createdAt: created(),
  },
  (t) => [index("ideas_brainstorm_idx").on(t.brainstormId), index("ideas_owner_idx").on(t.brandId, t.userId)],
);

/**
 * M4 copy drafts: an ad, post, email or landing text a person's Claude wrote with them. Private to that person until
 * they share it from the web, like brainstorms (row-level security, migration 0027). Checks aren't stored: they run
 * each time a draft is shown, so a rule added later still catches older copy.
 */
export const drafts = pgTable(
  "drafts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    /** Headline or email subject. */
    title: text("title"),
    body: text("body").notNull(),
    /** What it's for, in a line: "Launch week Instagram post". */
    purpose: text("purpose"),
    savedBy: actorKind("saved_by").notNull().default("agent"),
    sharedAt: timestamp("shared_at"),
    createdAt: created(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("drafts_owner_idx").on(t.brandId, t.userId, t.updatedAt)],
);

/**
 * M4 price plans: one person's unit economics for a product at a few prices. Private to that person until they share
 * it from the web (row-level security, migration 0028). A plan built on the brand's stored costs, which only owners
 * and admins see, can never be shared. Results aren't stored: they're worked out from the inputs each time.
 */
export const pricePlans = pgTable(
  "price_plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    variantId: uuid("variant_id").references(() => productVariants.id, { onDelete: "set null" }),
    prices: jsonb("prices").$type<number[]>().notNull(),
    costs: jsonb("costs").$type<Record<string, number | null>>().notNull(),
    /** The unit cost came from the brand's own (restricted) product costs. */
    usesBrandCosts: boolean("uses_brand_costs").notNull().default(false),
    note: text("note"),
    savedBy: actorKind("saved_by").notNull().default("agent"),
    sharedAt: timestamp("shared_at"),
    createdAt: created(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("price_plans_owner_idx").on(t.brandId, t.userId, t.updatedAt)],
);

/**
 * Customer interviews each person's Claude logged with them: who (described, never named), quotes, notes, and what
 * the interview says about each of the brief's assumptions. Private to the author until shared (RLS, 0029).
 */
export const interviews = pgTable(
  "interviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** A few words about the person, e.g. "candle buyer, 30s, rents". Never a name or contact details. */
    who: text("who").notNull(),
    heldOn: date("held_on"),
    notes: text("notes"),
    quotes: jsonb("quotes").$type<string[]>().notNull().default([]),
    findings: jsonb("findings").$type<{ about: "customer" | "problem" | "alternative" | "positioning" | "price" | "channels" | "other"; verdict: "supports" | "contradicts" | "unclear"; evidence: string }[]>().notNull().default([]),
    savedBy: actorKind("saved_by").notNull().default("agent"),
    sharedAt: timestamp("shared_at"),
    createdAt: created(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("interviews_owner_idx").on(t.brandId, t.userId, t.updatedAt)],
);

/**
 * Audience personas each person's Claude drew with them, from the brief, interviews and reviews. Every quote was
 * checked on save: in an interview the author could see, or on the review page it links. Private until shared (0030).
 */
export const personas = pgTable(
  "personas",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    summary: text("summary").notNull(),
    situation: text("situation"),
    goals: jsonb("goals").$type<string[]>().notNull().default([]),
    frustrations: jsonb("frustrations").$type<string[]>().notNull().default([]),
    buysWhere: text("buys_where"),
    pays: text("pays"),
    quotes: jsonb("quotes").$type<{ text: string; source: "interview" | "review"; url?: string; who?: string }[]>().notNull().default([]),
    savedBy: actorKind("saved_by").notNull().default("agent"),
    sharedAt: timestamp("shared_at"),
    createdAt: created(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("personas_owner_idx").on(t.brandId, t.userId, t.updatedAt)],
);

/**
 * Teammates the owner named to give research its second look. With none named, any teammate who isn't the proposer
 * or the owner can; named reviewers have REVIEW_OPEN_AFTER_HOURS before a request opens to everyone.
 */
export const researchReviewers = pgTable(
  "research_reviewers",
  {
    brandId: brandId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    addedBy: userRef("added_by"),
    createdAt: created(),
  },
  (t) => [primaryKey({ columns: [t.brandId, t.userId] })],
);

/** The brand's competitors. Their facts come only from approved research claims (competitor_facts). */
export const competitors = pgTable(
  "competitors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    name: text("name").notNull(),
    createdBy: userRef("created_by"),
    createdAt: created(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("competitors_brand_name_idx").on(t.brandId, sql`lower(${t.name})`)],
);

/** One checked, approved fact about a competitor, with its source and quote. */
export const competitorFacts = pgTable(
  "competitor_facts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    competitorId: uuid("competitor_id")
      .notNull()
      .references(() => competitors.id, { onDelete: "cascade" }),
    field: text("field").notNull(),
    claim: text("claim").notNull(),
    sourceUrl: text("source_url").notNull(),
    quote: text("quote").notNull(),
    sourceDate: date("source_date", { mode: "string" }),
    /** When our server last found the quote on the page. */
    checkedAt: timestamp("checked_at").notNull(),
    /** How many independent websites back it (1 or 2+). */
    sources: integer("sources").notNull().default(1),
    addedBy: userRef("added_by"),
    createdAt: created(),
  },
  (t) => [index("competitor_facts_competitor_idx").on(t.competitorId, t.field)],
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
    /** Set when the owner approved only part of a batch: what runs. `input` keeps the request as it was asked. */
    approvedInput: jsonb("approved_input").$type<Record<string, unknown>>(),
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
    note: text("note"),
    /** Requests stay open until the owner decides; once this passes, the worker emails the owner a reminder. */
    remindAt: timestamp("remind_at")
      .notNull()
      .default(sql`now() + interval '72 hours'`),
    remindedAt: timestamp("reminded_at"),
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
    /** Off: kept with its history, but not shown to agents or enforced. */
    active: boolean("active").notNull().default(true),
    createdBy: userRef("created_by"),
    createdAt: created(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("beliefs_brand_idx").on(t.brandId, t.kind)],
);

/** Every version of a belief, so a loosened or removed rule can always be seen and put back. */
export const beliefVersions = pgTable(
  "belief_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    beliefId: uuid("belief_id")
      .notNull()
      .references(() => beliefs.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    kind: beliefKind("kind").notNull(),
    text: text("text").notNull(),
    check: jsonb("check").$type<Record<string, unknown>>(),
    active: boolean("active").notNull(),
    authorId: userRef("author_id"),
    actionId: uuid("action_id"),
    createdAt: created(),
  },
  (t) => [uniqueIndex("belief_versions_belief_version_idx").on(t.beliefId, t.version)],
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
}, (t) => [index("oauth_codes_user_client_idx").on(t.userId, t.clientId)]);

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
  /** When the person first connected this client; kept when a refresh replaces the token. */
  connectedAt: timestamp("connected_at").notNull().defaultNow(),
  /** The last MCP call, to the minute. */
  lastUsedAt: timestamp("last_used_at"),
}, (t) => [index("oauth_tokens_user_client_idx").on(t.userId, t.clientId)]);

// ---------- Private beta ----------

/** People who tried to sign in without beta access. Operators approve them in /ops/waitlist. */
export const waitlist = pgTable("waitlist", {
  email: text("email").primaryKey(),
  name: text("name"),
  createdAt: created(),
  approvedAt: timestamp("approved_at"),
  approvedBy: userRef("approved_by"),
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

// ---------- Jobs (src/lib/jobs) ----------

export const jobStatus = pgEnum("job_status", ["draft", "quoted", "approved", "in_progress", "delivered", "accepted", "cancelled", "failed"]);
/** Who does the work: a Vybd operator, or a contributor through vybd-work. */
export const jobFulfiller = pgEnum("job_fulfiller", ["operator", "ecosystem"]);
export const jobEventKind = pgEnum("job_event_kind", ["status", "progress", "message", "result"]);

/**
 * Paid work a brand orders, at a fixed price. Any member asks for a quote; only the owner approves it (a paid_job
 * action, which always asks) and pays. Operators see every job through their own policy (drizzle/0034_jobs.sql).
 */
export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    type: text("type").notNull(),
    spec: jsonb("spec").$type<Record<string, unknown>>().notNull().default({}),
    status: jobStatus("status").notNull().default("quoted"),
    priceCents: integer("price_cents").notNull(),
    etaDays: integer("eta_days").notNull(),
    fulfiller: jobFulfiller("fulfiller").notNull().default("operator"),
    operatorId: userRef("operator_id"),
    /** The vybd-work engagement, for ecosystem jobs, and its one task when it is one-off. */
    engagementId: text("engagement_id"),
    workTaskId: text("work_task_id"),
    /** Who approved it: the engagement is posted on their behalf (X-Act-As). */
    approvedBy: userRef("approved_by"),
    checkoutSession: text("checkout_session"),
    paymentIntent: text("payment_intent"),
    result: jsonb("result").$type<{ summary: string; links: string[] }>(),
    createdBy: userRef("created_by"),
    createdAt: created(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("jobs_brand_idx").on(t.brandId, t.createdAt), index("jobs_status_idx").on(t.status, t.updatedAt)],
);

/** What happened to a job, in order: status changes, operator progress, messages, the result. Insert-only. */
export const jobEvents = pgTable(
  "job_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: brandId(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    kind: jobEventKind("kind").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    actorKind: actorKind("actor_kind").notNull(),
    actorId: text("actor_id"),
    createdAt: created(),
  },
  (t) => [index("job_events_job_idx").on(t.jobId, t.createdAt)],
);

/** vybd-work webhook deliveries already applied (CONTRACT.md §5: dedupe on X-Vybd-Delivery). Not readable by the app. */
export const workDeliveries = pgTable("work_deliveries", {
  id: text("id").primaryKey(),
  event: text("event").notNull(),
  jobId: uuid("job_id"),
  receivedAt: timestamp("received_at").notNull().defaultNow(),
});

/**
 * What vybd-brain last got for each brand record (its CONTRACT.md §4): a fingerprint and the version the brain has.
 * Written by the brain_sync_* functions (migration 0038); a brand sees only its own rows.
 */
export const brainSync = pgTable(
  "brain_sync",
  {
    recordType: text("record_type").notNull(),
    recordId: uuid("record_id").notNull(),
    businessId: uuid("business_id").notNull(),
    brandId: uuid("brand_id").notNull(),
    fingerprint: text("fingerprint").notNull(),
    version: integer("version").notNull(),
    syncedAt: timestamp("synced_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.recordType, t.recordId] })],
);
