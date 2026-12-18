import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import { ACTION_CLASSES, DEFAULT_MODES, type ActionClass, type Ctx, type Verdict } from "@/lib/contracts";
import { InvalidStateError } from "@/lib/core";
import { DEFAULT_DAILY_INSTANT_CREDITS } from "./decide";

/**
 * Approval settings the owner can change, one per kind of action, each change a new version in `policies`
 * (decide() reads the newest). What each kind may be set to is fixed here, so the floors can't be lowered from
 * anywhere: brain changes always follow the owner-only rule and paid jobs always ask. Hard rules (beliefs) still
 * block whatever is set here, and writes from connected AI apps or after reading outside content still ask.
 */

export type LimitKey = "dailyCredits" | "autoUnderCredits";

export interface ClassRule {
  name: string;
  /** What it covers, in a founder's words. */
  about: string;
  /** Modes it can be set to, loosest last. Empty: fixed, not editable. */
  modes: readonly Verdict[];
  /** Why it can't be changed, or why some modes are missing. */
  fixed?: string;
  limit?: { key: LimitKey; label: string; help: string; default?: number; max: number; appliesTo: Verdict };
}

export const CLASS_RULES: Record<ActionClass, ClassRule> = {
  read: { name: "Reading", about: "Looking things up in the brand: the brief, knowledge, products.", modes: [], fixed: "Reading never changes anything, so it always runs." },
  draft: { name: "Drafts", about: "Writing drafts the team reviews before they're used: posts, emails, copy.", modes: ["ask", "auto"] },
  instant_tool: {
    name: "Instant tools",
    about: "Quick lookups that cost credits, like a web search or a market scan.",
    modes: ["block", "ask", "auto"],
    limit: {
      key: "dailyCredits",
      label: "Daily limit",
      help: "Credits they may spend on their own each day (UTC). Past it, each one asks.",
      default: DEFAULT_DAILY_INSTANT_CREDITS,
      max: 100_000,
      appliesTo: "auto",
    },
  },
  delegate: { name: "Giving tasks to others", about: "Giving a teammate a task, or handing on part of one. Tasks can be handed on at most 3 times.", modes: ["block", "ask", "auto"] },
  write_knowledge: {
    name: "Changes to the brand brain",
    about: "The brief, beliefs, knowledge, products and suppliers.",
    modes: [],
    fixed: "You change them directly on the web; every other change, your own agent's included, waits for you. This can't be changed.",
  },
  paid_job: {
    name: "Paid jobs",
    about: "Ordering work from a Vybd operator.",
    modes: ["block", "ask"],
    fixed: "Spending money always needs your approval, so these can't run on their own. You can switch them off.",
  },
  post_gig: {
    name: "Posting gigs",
    about: "Posting paid tasks for people outside the team.",
    modes: ["block", "ask"],
    limit: {
      key: "autoUnderCredits",
      label: "Approve on its own up to",
      help: "Credits. A gig costing this much or less doesn't ask. Leave empty to approve each one yourself.",
      max: 100_000,
      appliesTo: "ask",
    },
  },
  connector_write: {
    name: "Changes in connected apps",
    about: "Writing to Shopify, Slack and other apps you connect.",
    modes: ["block", "ask", "auto"],
    fixed: "Requests from a connected AI app, or after an agent read outside content, still ask whatever you set.",
  },
  personal: {
    name: "Their own notes and tasks",
    about: "Each person's private memory and the tasks on their own list.",
    modes: [],
    fixed: "These change nothing in the brand, so they always run. Notes stay private to the person who wrote them; sharing one with the brand is a change you approve.",
  },
};

export const MODE_LABELS: Record<Verdict, string> = { auto: "Runs on its own", ask: "Asks you first", block: "Never runs" };

export interface ClassSettingView {
  actionClass: ActionClass;
  rule: ClassRule;
  mode: Verdict;
  limit: number | null;
  /** 0 when the brand never changed it (the default applies). */
  version: number;
  changedAt: Date | null;
  changedBy: string | null;
  isDefault: boolean;
}

async function newest(tx: Tx, brandId: string, cls: ActionClass) {
  const [r] = await tx
    .select({
      mode: schema.policies.mode,
      limits: schema.policies.limits,
      version: schema.policies.version,
      createdAt: schema.policies.createdAt,
      by: sql<string | null>`coalesce(${schema.users.name}, ${schema.users.email})`,
    })
    .from(schema.policies)
    .leftJoin(schema.users, eq(schema.users.id, schema.policies.createdBy))
    .where(and(eq(schema.policies.brandId, brandId), eq(schema.policies.actionClass, cls)))
    .orderBy(desc(schema.policies.version))
    .limit(1);
  return r ?? null;
}

function limitOf(rule: ClassRule, limits: Record<string, unknown> | null | undefined): number | null {
  if (!rule.limit) return null;
  const v = limits?.[rule.limit.key];
  return typeof v === "number" && Number.isFinite(v) ? v : (rule.limit.default ?? null);
}

export async function approvalSettings(tx: Tx, brandId: string): Promise<ClassSettingView[]> {
  const out: ClassSettingView[] = [];
  for (const cls of ACTION_CLASSES) {
    const rule = CLASS_RULES[cls];
    const r = await newest(tx, brandId, cls);
    out.push({
      actionClass: cls,
      rule,
      mode: r?.mode ?? DEFAULT_MODES[cls],
      limit: limitOf(rule, r?.limits),
      version: r?.version ?? 0,
      changedAt: r?.createdAt ?? null,
      changedBy: r?.by ?? null,
      isDefault: !r,
    });
  }
  return out;
}

export interface SettingInput {
  actionClass: ActionClass;
  mode: Verdict;
  /** The class's limit (see CLASS_RULES); null clears it. */
  limit?: number | null;
  /** The version read (0 when it was the default). */
  baseVersion?: number;
}

export function normalizeSetting(input: SettingInput) {
  const rule = CLASS_RULES[input.actionClass];
  if (!rule) throw new Error(`There's no kind of action called "${String(input.actionClass)}".`);
  if (!rule.modes.length) throw new Error(`${rule.name}: ${rule.fixed}`);
  if (!rule.modes.includes(input.mode)) throw new Error(`${rule.name} can't be set to "${MODE_LABELS[input.mode] ?? input.mode}". ${rule.fixed ?? ""}`.trim());
  const limits: Record<string, number> = {};
  if (rule.limit && input.limit !== undefined && input.limit !== null) {
    const n = input.limit;
    if (!Number.isInteger(n) || n < 0 || n > rule.limit.max) throw new Error(`${rule.limit.label} is a whole number of credits from 0 to ${rule.limit.max.toLocaleString("en-US")}.`);
    limits[rule.limit.key] = n;
  }
  return { actionClass: input.actionClass, mode: input.mode, limits };
}

/** Saves a new version of one kind's setting. Nothing changes (and no version is made) when it's the same. */
export async function setApprovalSetting(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId">, input: SettingInput) {
  const n = normalizeSetting(input);
  const rule = CLASS_RULES[n.actionClass];
  const cur = await newest(tx, ctx.brandId, n.actionClass);
  const curVersion = cur?.version ?? 0;
  if (input.baseVersion !== undefined && input.baseVersion !== curVersion) {
    throw new InvalidStateError(`The setting for ${rule.name.toLowerCase()} changed since you read it (now version ${curVersion}). Reload and set it again.`);
  }
  const curMode = cur?.mode ?? DEFAULT_MODES[n.actionClass];
  const curLimit = limitOf(rule, cur?.limits);
  const newLimit = limitOf(rule, n.limits);
  if (curMode === n.mode && curLimit === newLimit && (cur || newLimit === (rule.limit?.default ?? null))) {
    return { actionClass: n.actionClass, version: curVersion, changed: false };
  }
  const version = curVersion + 1;
  await tx.insert(schema.policies).values({ brandId: ctx.brandId, actionClass: n.actionClass, mode: n.mode, limits: n.limits, version, createdBy: ctx.principalId });
  return { actionClass: n.actionClass, version, changed: true };
}

const STRICTNESS: Record<Verdict, number> = { block: 2, ask: 1, auto: 0 };

/** What a change does, in words, and whether it removes protection. For the approval card and the activity log. */
export function describeSettingChange(
  rule: ClassRule,
  from: { mode: Verdict; limit: number | null },
  to: { mode: Verdict; limit: number | null },
): { changes: { label: string; from: string | null; to: string | null }[]; lessProtection: string | null } {
  const changes = [];
  if (from.mode !== to.mode) changes.push({ label: rule.name, from: MODE_LABELS[from.mode], to: MODE_LABELS[to.mode] });
  const lim = rule.limit;
  if (lim && from.limit !== to.limit) changes.push({ label: lim.label, from: from.limit === null ? "none" : `${from.limit} credits`, to: to.limit === null ? "none" : `${to.limit} credits` });
  let lessProtection: string | null = null;
  if (STRICTNESS[to.mode] < STRICTNESS[from.mode]) {
    lessProtection = `${rule.name} will ${to.mode === "auto" ? "run without asking you" : "be able to run again, after asking you"}.`;
  } else if (lim && to.mode === lim.appliesTo && (to.limit ?? 0) > (from.mode === lim.appliesTo ? (from.limit ?? 0) : 0)) {
    lessProtection =
      lim.key === "dailyCredits"
        ? `${rule.name} may spend up to ${to.limit} credits a day without asking you.`
        : `Gigs costing up to ${to.limit} credits will be approved without asking you.`;
  }
  return { changes, lessProtection };
}
