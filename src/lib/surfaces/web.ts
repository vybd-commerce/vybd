import "server-only";
import { and, desc, eq, inArray, sql as dsql } from "drizzle-orm";
import { schema } from "@/db";
import type { ApprovalItem, Ctx, MemberRole, Visibility } from "@/lib/contracts";
import { appUrl, chatEnabled, personCtx, withBrand, withUser } from "@/lib/core";
import { BRIEF_FIELDS, BRIEF_LABELS, briefFieldsSchema, getBrief, isFilled, listItems, REQUIRED_FOR_USABLE, staleCount, type BriefFieldKey } from "@/lib/knowledge";
import { roleCan } from "@/lib/identity";
import { openTaskCount } from "@/lib/personal";
import { pricedUnder, RULE_CHECK, violates, type RuleCheck } from "@/lib/policy";
import { approvals, PRIVATE_TOOLS } from "@/lib/system";
import { knowledgeCardOf } from "./knowledge";
import { productCardOf } from "./products";
import { researchCardOf } from "./research";
import { waitingForMyLook } from "@/lib/research";
import { supplierCardOf } from "./suppliers";
import { beliefCardOf } from "./beliefs";
import { settingCardOf } from "./settings";
import { teamCardOf } from "./team";
import { taskCardOf } from "./personal";

/**
 * M7 web surface (P0-16): what the workspace pages read. Every query runs under the brand's RLS scope, as the
 * signed-in member; pages never query the database themselves.
 */

/** The member's Ctx for a web request, or null when they aren't in this brand (pages show "not found"). */
export async function memberCtx(userId: string, brandId: string): Promise<Ctx | null> {
  if (!/^[0-9a-f-]{36}$/i.test(brandId)) return null;
  const [m] = await withUser(userId, (tx) =>
    tx
      .select({ role: schema.members.role })
      .from(schema.members)
      .where(and(eq(schema.members.brandId, brandId), eq(schema.members.userId, userId))),
  );
  return m ? personCtx({ brandId, userId, role: m.role as MemberRole, surface: "web" }) : null;
}

const scope = (ctx: Ctx) => ({ brandId: ctx.brandId, userId: ctx.principalId });

/** May this person see a message at this visibility? Private is the author's (or the run's requester's) alone. */
function canSee(ctx: Ctx, v: Visibility, ownerIds: (string | null)[]) {
  if (v === "private") return ownerIds.includes(ctx.principalId);
  if (v === "restricted") return roleCan(ctx.role, "view_restricted");
  return true;
}

export type Shell = Awaited<ReturnType<typeof shellView>>;

/** The frame around every page: brand, the person's brands, pending count, recent chats. */
export async function shellView(ctx: Ctx) {
  const [pending, inBrand] = await Promise.all([
    approvals.listPending(ctx),
    withBrand(scope(ctx), async (tx) => {
      const [brand] = await tx.select().from(schema.brands).where(eq(schema.brands.id, ctx.brandId));
      const [me] = await tx.select({ name: schema.users.name, email: schema.users.email }).from(schema.users).where(eq(schema.users.id, ctx.principalId));
      // The person's recent web chats, titled by their first message.
      const chats = await tx
        .select({
          id: schema.conversations.id,
          createdAt: schema.conversations.createdAt,
          // Name the outer table: inside a subquery Drizzle renders the bare column, which would bind to m.id.
          title: dsql<string | null>`(select m.content from messages m where m.conversation_id = "conversations"."id" and m.role = 'user' order by m.created_at limit 1)`,
        })
        .from(schema.conversations)
        .where(and(eq(schema.conversations.startedBy, ctx.principalId), eq(schema.conversations.surface, "web")))
        .orderBy(desc(schema.conversations.createdAt))
        .limit(8);
      return { brand, me, chats, openTasks: await openTaskCount(tx, ctx), toReview: (await waitingForMyLook(tx, ctx)).length };
    }),
  ]);
  const brands = await withUser(ctx.principalId, (tx) =>
    tx
      .select({ id: schema.brands.id, name: schema.brands.name })
      .from(schema.members)
      .innerJoin(schema.brands, eq(schema.brands.id, schema.members.brandId))
      .where(eq(schema.members.userId, ctx.principalId))
      .orderBy(schema.brands.createdAt),
  );
  return {
    brand: { id: inBrand.brand.id, name: inBrand.brand.name },
    brands,
    me: { name: inBrand.me?.name ?? null, email: inBrand.me?.email ?? "", role: ctx.role },
    pendingCount: pending.length,
    openTasks: inBrand.openTasks,
    /** Research requests waiting for this person's second look (Competitors page). */
    toReview: inBrand.toReview,
    chats: inBrand.chats.map((c) => ({ id: c.id, title: (c.title ?? "New chat").slice(0, 60), createdAt: c.createdAt })),
    canSeeActivity: roleCan(ctx.role, "view_audit"),
    canSeeSuppliers: roleCan(ctx.role, "view_restricted"),
    chatEnabled: chatEnabled(),
  };
}

/** What became of the requests a "Waiting for approval" note is about. */
export type ApprovalOutcome = "pending" | "approved" | "rejected" | "expired" | "mixed";
export type ChatMessage = {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  createdAt: Date;
  runId: string | null;
  /** Set on a run's "Waiting for approval" note, so the chat can say how it was decided. */
  approval?: ApprovalOutcome;
};

const WAITING_NOTE = "Waiting for approval";
export type RunState = "queued" | "running" | "waiting" | "done" | "failed" | "cancelled" | null;

/** A conversation the person may see, its messages, the state of its latest run, and the brief beside it. */
export async function chatView(ctx: Ctx, conversationId: string | null) {
  return withBrand(scope(ctx), async (tx) => {
    let conversation: string | null = null;
    if (conversationId && /^[0-9a-f-]{36}$/i.test(conversationId)) {
      const [c] = await tx.select().from(schema.conversations).where(eq(schema.conversations.id, conversationId));
      if (c && (c.startedBy === ctx.principalId || roleCan(ctx.role, "view_restricted"))) conversation = c.id;
    }
    const messages: ChatMessage[] = [];
    let runState: RunState = null;
    let agentId: string | null = null;
    const [agent] = await tx.select({ id: schema.agents.id }).from(schema.agents).where(eq(schema.agents.kind, "brand")).limit(1);
    agentId = agent?.id ?? null;

    if (conversation) {
      const rows = await tx
        .select({ m: schema.messages, runBy: schema.runs.principalId })
        .from(schema.messages)
        .leftJoin(schema.runs, eq(schema.runs.id, schema.messages.runId))
        .where(eq(schema.messages.conversationId, conversation))
        .orderBy(schema.messages.createdAt);
      for (const { m, runBy } of rows) {
        if (!canSee(ctx, m.visibility as Visibility, [m.authorId, runBy])) continue;
        messages.push({ id: m.id, role: m.role === "operator" ? "system" : m.role, content: m.content, createdAt: m.createdAt, runId: m.runId });
      }
      await markApprovals(tx, messages);
      const [last] = await tx
        .select({ status: schema.runs.status })
        .from(schema.runs)
        .where(eq(schema.runs.conversationId, conversation))
        .orderBy(desc(schema.runs.createdAt))
        .limit(1);
      runState = (last?.status as RunState) ?? null;
    }

    const brief = await getBrief(tx, ctx.brandId);
    const fields = (brief?.fields ?? {}) as Partial<Record<BriefFieldKey, unknown>>;
    return {
      conversationId: conversation,
      agentId,
      messages,
      runState,
      brief: {
        version: brief?.version ?? 0,
        updatedAt: brief?.createdAt ?? null,
        fields: BRIEF_FIELDS.map((k) => ({ key: k, label: BRIEF_LABELS[k], value: show(fields[k]) })),
        /** Fields the brief needs before it is usable, still empty. */
        missing: REQUIRED_FOR_USABLE.filter((k) => !isFilled(fields[k])),
      },
    };
  });
}

/**
 * Gives each "Waiting for approval" note the outcome of the requests it announced: the run's approvals created
 * after its previous note and no later than this one. Requests stay open until decided; old ones may say expired.
 */
async function markApprovals(tx: Tx, messages: ChatMessage[]) {
  const notes = messages.filter((m) => m.role === "system" && m.runId && m.content.startsWith(WAITING_NOTE));
  if (!notes.length) return;
  const rows = await tx
    .select({ runId: schema.actions.runId, decision: schema.approvals.decision, createdAt: schema.approvals.createdAt })
    .from(schema.approvals)
    .innerJoin(schema.actions, eq(schema.actions.id, schema.approvals.actionId))
    .where(inArray(schema.actions.runId, [...new Set(notes.map((n) => n.runId!))]));
  const previous = new Map<string, number>();
  for (const note of notes) {
    const from = previous.get(note.runId!) ?? -Infinity;
    const to = note.createdAt.getTime();
    previous.set(note.runId!, to);
    const outcomes = new Set(
      rows
        .filter((r) => r.runId === note.runId && r.createdAt.getTime() > from && r.createdAt.getTime() <= to)
        .map((r) => r.decision),
    );
    note.approval = outcomes.size === 0 ? "pending" : outcomes.size === 1 ? ([...outcomes][0] as ApprovalOutcome) : outcomes.has("pending") ? "pending" : "mixed";
  }
}

/** Days after which a brief that hasn't changed is flagged for a look. A placeholder until founders tell us. */
export const STALE_AFTER_DAYS = 90;

const SOURCE_NAMES: Record<string, string> = { user_edit: "edited by hand", chat: "from a chat", mcp: "from a connected AI app", agent: "from the brand agent", job: "from a job" };

export type QualityCheck = { ok: boolean; label: string; detail?: string; href?: string };

/**
 * The brand's home: what the brain holds, how complete and current it is, what's waiting, and how to reach it
 * from an AI app. Everything here is read from stored data; no model is involved.
 */
export async function brainView(ctx: Ctx, now = new Date()) {
  const [pending, recent] = await Promise.all([approvals.listPending(ctx), activityView(ctx, { limit: 5 })]);
  return withBrand(scope(ctx), async (tx) => {
    const [brand] = await tx.select({ name: schema.brands.name, stage: schema.brands.stage }).from(schema.brands).where(eq(schema.brands.id, ctx.brandId));
    const brief = await getBrief(tx, ctx.brandId);
    const fields = (brief?.fields ?? {}) as Partial<Record<BriefFieldKey, unknown>>;
    const beliefs = await tx
      .select({ kind: schema.beliefs.kind, text: schema.beliefs.text, check: schema.beliefs.check })
      .from(schema.beliefs)
      .where(and(eq(schema.beliefs.brandId, ctx.brandId), eq(schema.beliefs.active, true)))
      .orderBy(schema.beliefs.createdAt);
    const author = brief?.authorId ? (await names(tx, [brief.authorId])).get(brief.authorId) : null;
    const knowledge = await listItems(tx, ctx, { limit: 5 });
    const staleItems = await staleCount(tx, ctx, now);

    const filled = BRIEF_FIELDS.filter((k) => isFilled(fields[k]));
    const missingRequired = REQUIRED_FOR_USABLE.filter((k) => !isFilled(fields[k]));
    const ageDays = brief ? Math.floor((now.getTime() - brief.createdAt.getTime()) / 86_400_000) : null;
    const openQuestions = Array.isArray(fields.openQuestions) ? fields.openQuestions.length : 0;

    const checks: QualityCheck[] = [
      missingRequired.length
        ? { ok: false, label: "Not usable yet", detail: `Still needed: ${missingRequired.map((k) => BRIEF_LABELS[k]).join(", ")}.` }
        : { ok: true, label: "Usable", detail: "One-liner, customer and positioning are filled in." },
      { ok: filled.length === BRIEF_FIELDS.length, label: `${filled.length} of ${BRIEF_FIELDS.length} brief fields filled` },
    ];
    if (ageDays !== null && ageDays >= STALE_AFTER_DAYS) checks.push({ ok: false, label: `Not changed in ${ageDays} days`, detail: "Check it still holds." });
    // The brief should agree with the brand's own hard rules (the same checks that block changes).
    if (isFilled(fields.price)) {
      for (const b of beliefs) {
        if (b.kind !== "rule" || !b.check) continue;
        const why = violates(b.check as RuleCheck, { tool: "update_brief", actionClass: "write_knowledge", input: { fields: { price: fields.price } }, estCredits: 0, idempotencyKey: "" });
        if (why) checks.push({ ok: false, label: "The brief breaks a brand rule", detail: `${why}. Rule: ${b.text}.` });
      }
    }
    // Product records should keep to the price floor too: an edit to one that doesn't is blocked until it's fixed.
    for (const b of beliefs) {
      const floor = b.kind === "rule" ? RULE_CHECK.safeParse(b.check) : null;
      if (!floor?.success || floor.data.type !== "price_floor") continue;
      const under = await pricedUnder(tx, ctx.brandId, floor.data.minCents);
      if (under.length) {
        const first = under[0];
        checks.push({
          ok: false,
          label: `${under.length === 50 ? "50+" : under.length} product variant${under.length === 1 ? " breaks" : "s break"} a brand rule`,
          detail: `${first.product}${first.variant === "Default" ? "" : ` (${first.variant})`} is priced ${first.price}. Rule: ${b.text}. Edits to it are blocked until the price is fixed.`,
          href: `/brands/${ctx.brandId}/products/${first.productId}`,
        });
      }
    }
    if (openQuestions) checks.push({ ok: false, label: `${openQuestions} open question${openQuestions === 1 ? "" : "s"}`, detail: "Listed in the brief." });
    if (staleItems) {
      checks.push({
        ok: false,
        label: `${staleItems} knowledge item${staleItems === 1 ? " may be" : "s may be"} out of date`,
        detail: "Confirm, update or replace them; answers that use them say they may be out of date.",
        href: `/brands/${ctx.brandId}/knowledge?show=stale`,
      });
    }

    return {
      brand: { name: brand?.name ?? "", stage: brand?.stage ?? "" },
      canEditDirectly: roleCan(ctx.role, "approve_action"),
      brief: {
        version: brief?.version ?? 0,
        updatedAt: brief?.createdAt ?? null,
        source: brief ? (SOURCE_NAMES[brief.source] ?? brief.source) : null,
        authorName: author ?? null,
        fields: BRIEF_FIELDS.map((k) => ({ key: k, label: BRIEF_LABELS[k], value: show(fields[k]) })),
      },
      beliefs: {
        voice: beliefs.filter((b) => b.kind === "voice").map((b) => b.text),
        values: beliefs.filter((b) => b.kind === "value").map((b) => b.text),
        rules: beliefs.filter((b) => b.kind === "rule").map((b) => b.text),
      },
      checks,
      knowledge: { total: knowledge.total, recent: knowledge.items.map((i) => ({ id: i.id, title: i.title, updatedAt: i.updatedAt })) },
      pendingCount: pending.length,
      /** Null for members: the activity log is for owners and admins. */
      recent,
      mcpUrl: `${appUrl()}/api/mcp`,
    };
  });
}

const LIST_FIELDS: readonly BriefFieldKey[] = ["competitors", "channels", "nameDirections", "openQuestions"];

/** The brief as a form: each field's current value, a hint, and whether this person's edits apply straight away. */
export async function briefEditView(ctx: Ctx) {
  return withBrand(scope(ctx), async (tx) => {
    const brief = await getBrief(tx, ctx.brandId);
    const fields = (brief?.fields ?? {}) as Partial<Record<BriefFieldKey, unknown>>;
    return {
      version: brief?.version ?? 0,
      updatedAt: brief?.createdAt ?? null,
      /** The owner saves directly; everyone else's edits go to them for approval (policy/decide.ts). */
      appliesDirectly: roleCan(ctx.role, "approve_action"),
      fields: BRIEF_FIELDS.map((k) => {
        const v = fields[k];
        const list = LIST_FIELDS.includes(k);
        return {
          key: k,
          label: BRIEF_LABELS[k],
          // .partial() wraps each field; the description sits on the inner schema.
          hint: briefFieldsSchema.shape[k].unwrap().description ?? "",
          list,
          required: REQUIRED_FOR_USABLE.includes(k),
          /** Lists as one item per line. */
          value: list ? (Array.isArray(v) ? v.map(String).join("\n") : "") : typeof v === "string" ? v : "",
        };
      }),
    };
  });
}

/** Form text → the fields that differ from the current brief. Lists are one item per line; blank clears. */
export function briefChangesFromForm(form: FormData, current: { key: BriefFieldKey; list: boolean; value: string }[]) {
  const changed: Record<string, string | string[]> = {};
  for (const f of current) {
    const got = form.get(f.key);
    if (typeof got !== "string") continue;
    const raw = got.replace(/\r\n?/g, "\n"); // browsers send textarea line breaks as CRLF
    if (f.list) {
      const items = raw.split("\n").map((x) => x.trim()).filter(Boolean);
      if (items.join("\n") !== f.value) changed[f.key] = items;
    } else {
      const text = raw.trim();
      if (text !== f.value.trim()) changed[f.key] = text;
    }
  }
  return changed;
}

/** Approvals inbox cards, each with the brief field's current value next to the proposed one. */
export async function approvalsView(ctx: Ctx) {
  const items = await approvals.listPending(ctx);
  return withBrand(scope(ctx), async (tx) => {
    const brief = await getBrief(tx, ctx.brandId);
    const current = (brief?.fields ?? {}) as Record<string, unknown>;
    const people = await names(tx, items.map((i) => i.requestedBy));
    const surfaces = items.length
      ? await tx
          .select({ id: schema.actions.id, surface: schema.actions.surface, actorKind: schema.actions.actorKind, tainted: schema.runs.tainted })
          .from(schema.actions)
          .leftJoin(schema.runs, eq(schema.runs.id, schema.actions.runId))
          .where(inArray(schema.actions.id, items.map((i) => i.actionId)))
      : [];
    const meta = new Map(surfaces.map((s) => [s.id, s]));
    const cards = new Map<string, Awaited<ReturnType<typeof knowledgeCardOf>>>();
    const productCards = new Map<string, Awaited<ReturnType<typeof productCardOf>>>();
    const supplierCards = new Map<string, Awaited<ReturnType<typeof supplierCardOf>>>();
    const beliefCards = new Map<string, Awaited<ReturnType<typeof beliefCardOf>>>();
    const settingCards = new Map<string, Awaited<ReturnType<typeof settingCardOf>>>();
    const researchCards = new Map<string, Awaited<ReturnType<typeof researchCardOf>>>();
    for (const i of items) {
      researchCards.set(i.approvalId, await researchCardOf(tx, ctx, i));
      cards.set(i.approvalId, await knowledgeCardOf(tx, ctx, i));
      productCards.set(i.approvalId, await productCardOf(tx, ctx, i));
      supplierCards.set(i.approvalId, await supplierCardOf(tx, ctx, i));
      beliefCards.set(i.approvalId, await beliefCardOf(tx, ctx, i));
      settingCards.set(i.approvalId, (await settingCardOf(tx, ctx, i)) ?? (await teamCardOf(tx, ctx, i)) ?? (await taskCardOf(tx, ctx, i)));
    }
    return {
      canDecide: roleCan(ctx.role, "approve_action"),
      briefVersion: brief?.version ?? 0,
      items: items.map((i: ApprovalItem) => ({
        ...i,
        requestedByName: people.get(i.requestedBy) ?? "Someone",
        surface: meta.get(i.actionId)?.surface ?? "web",
        /** person: they edited it themselves; agent: their brand agent or a connected AI app asked. */
        byPerson: meta.get(i.actionId)?.actorKind === "person",
        tainted: meta.get(i.actionId)?.tainted ?? false,
        changes: i.tool === "update_brief" ? changesOf(i.input, current) : null,
        knowledge: cards.get(i.approvalId) ?? null,
        product: productCards.get(i.approvalId) ?? null,
        supplier: supplierCards.get(i.approvalId) ?? null,
        belief: beliefCards.get(i.approvalId) ?? null,
        setting: settingCards.get(i.approvalId) ?? null,
        research: researchCards.get(i.approvalId) ?? null,
      })),
    };
  });
}

function changesOf(input: Record<string, unknown>, current: Record<string, unknown>) {
  const fields = (input.fields ?? null) as Record<string, unknown> | null;
  if (!fields || typeof fields !== "object") return null;
  return Object.entries(fields).map(([key, to]) => ({
    key,
    label: (BRIEF_LABELS as Record<string, string>)[key] ?? key,
    from: show(current[key]),
    to: show(to),
  }));
}

/** A brief value as text: lists joined, empty values as null. */
function show(v: unknown): string | null {
  if (!isFilled(v)) return null;
  return Array.isArray(v) ? v.map(String).join(" · ") : String(v);
}

type Tx = Parameters<Parameters<typeof withBrand>[1]>[0];

async function names(tx: Tx, ids: (string | null)[]) {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  if (!unique.length) return new Map<string, string>();
  const rows = await tx.select({ id: schema.users.id, name: schema.users.name, email: schema.users.email }).from(schema.users).where(inArray(schema.users.id, unique));
  return new Map(rows.map((r) => [r.id, r.name || r.email || "Someone"]));
}

export type ActivityItem = {
  id: number;
  at: Date;
  event: string;
  actor: { kind: "person" | "agent" | "claude" | "system"; name: string; forName: string | null };
  tool: string | null;
  refs: Record<string, unknown>;
  change: boolean;
};

/** Things that changed something, or that a founder must know (taint, guarded output). Reads and run chatter aren't. */
const CHANGE_EVENTS = /^(identity\.|core\.action\.|policy\.|runtime\.run\.(tainted|output_guarded|failed|cancelled))/;

/** The brand's activity log, newest first. Owners and admins only (view_audit). */
export async function activityView(ctx: Ctx, opts: { all?: boolean; limit?: number } = {}) {
  if (!roleCan(ctx.role, "view_audit")) return null;
  return withBrand(scope(ctx), async (tx) => {
    const rows = await tx
      .select({ e: schema.auditEvents, tool: schema.actions.tool })
      .from(schema.auditEvents)
      .leftJoin(schema.actions, eq(schema.actions.id, schema.auditEvents.actionId))
      .where(
        and(
          opts.all ? undefined : dsql`${schema.auditEvents.event} ~ ${CHANGE_EVENTS.source}`,
          // Someone's private memory isn't the brand's business: not even that they used it.
          dsql`coalesce(${schema.actions.tool}, ${schema.auditEvents.refs} ->> 'tool', '') not in (${dsql.join(PRIVATE_TOOLS.map((n) => dsql`${n}`), dsql`, `)})`,
        ),
      )
      .orderBy(desc(schema.auditEvents.id))
      .limit(opts.limit ?? 200);
    const people = await names(tx, rows.flatMap(({ e }) => [e.principalId, e.actorKind === "person" ? e.actorId : null]));
    return rows.map(({ e, tool }): ActivityItem => {
      const forName = e.principalId ? (people.get(e.principalId) ?? null) : null;
      const actor: ActivityItem["actor"] =
        e.actorKind === "person"
          ? { kind: "person", name: people.get(e.actorId) ?? "Someone", forName: null }
          : e.actorKind === "agent" && e.actorId.startsWith("mcp:")
            ? { kind: "claude", name: "Claude", forName }
            : e.actorKind === "agent"
              ? { kind: "agent", name: "Brand agent", forName }
              : { kind: "system", name: e.actorKind === "operator" ? "Vybd support" : "Vybd", forName: null };
      return {
        id: e.id,
        at: e.createdAt,
        event: e.event,
        actor,
        tool: tool ?? ((e.refs as Record<string, unknown>).tool as string | undefined) ?? null,
        refs: e.refs as Record<string, unknown>,
        change: CHANGE_EVENTS.test(e.event),
      };
    });
  });
}
