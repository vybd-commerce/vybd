import {
  DEFAULT_MODES,
  MAX_DELEGATION_DEPTH,
  READ_ONLY_CLASSES,
  type ActionClass,
  type Ctx,
  type PolicyDecision,
  type ProposedAction,
  type Verdict,
} from "@/lib/contracts";
import { roleCan } from "@/lib/identity";
import { violates, type HardRule } from "./rules";

/** Instant tools run automatically up to this many credits a day, then ask. Placeholder until pricing settles. */
export const DEFAULT_DAILY_INSTANT_CREDITS = 50;

/** Action classes and verdicts in words a founder reads on an approval card. */
const CLASS_NAMES: Record<ActionClass, string> = {
  read: "reading",
  draft: "drafts",
  instant_tool: "instant tools",
  delegate: "giving tasks to others",
  write_knowledge: "changes to your brand's knowledge",
  paid_job: "paid jobs",
  post_gig: "posting gigs",
  connector_write: "changes in connected apps",
  personal: "your own notes and tasks",
};
const MODE_NAMES: Record<Verdict, string> = { auto: "run without asking", ask: "need approval", block: "never run" };
const MODE_NAMES_DEFAULT: Record<Verdict, string> = { auto: "run without asking by default", ask: "need approval by default", block: "are off by default" };
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

export type ClassSetting = {
  mode: Verdict;
  version: number;
  limits: { dailyCredits?: number; autoUnderCredits?: number };
};

/** Everything evaluate() needs about a brand, loaded once per call (engine.ts). */
export type BrandPolicy = {
  overrides: Partial<Record<ActionClass, ClassSetting>>;
  rules: HardRule[];
  /** Credits of instant tools already run today (UTC). */
  instantCreditsToday: number;
};

export const EMPTY_POLICY: BrandPolicy = { overrides: {}, rules: [], instantCreditsToday: 0 };

/**
 * Classes whose floor is ask: a brand can't set them to auto. Spending money always needs a person, and only
 * the owner changes the brand brain, so every other change to it (the owner's own agent included) is a request.
 */
const ALWAYS_ASK: readonly ActionClass[] = ["paid_job", "write_knowledge"];
const FLOOR_REASONS: Partial<Record<ActionClass, string>> = {
  paid_job: "Paid jobs always need approval",
  write_knowledge: "Only the owner changes the brand directly (its brief, knowledge, beliefs, products, settings and team); everyone else's changes are sent to them to approve",
};

const raise = (v: Verdict): Verdict => (v === "auto" ? "ask" : v);

/**
 * The policy decision, as a pure function. Order matters:
 *   1. hard rules (block, always win) and the delegation depth limit
 *   2. a person's own memory and tasks always run; the owner editing the brand's knowledge themselves on the web applies it; anyone else's edit asks
 *   3. the brand's mode for the class, or the default; class floors and limits
 *   4. escalations that can only raise auto to ask: writes from MCP, writes in a tainted run
 */
export function decide(action: ProposedAction, ctx: Ctx, policy: BrandPolicy): PolicyDecision {
  const cls = action.actionClass;
  const writes = !READ_ONLY_CLASSES.includes(cls);

  if (writes) {
    for (const rule of policy.rules) {
      const why = violates(rule.check, action);
      if (why) return { verdict: "block", rule: `rule:${rule.check.type}`, reasons: [why, `Brand rule: ${rule.text}`] };
    }
  }
  if (cls === "delegate" && ctx.depth >= MAX_DELEGATION_DEPTH) {
    return { verdict: "block", rule: "delegation_depth", reasons: [`Tasks can be handed on at most ${MAX_DELEGATION_DEPTH} times`] };
  }

  // A person's own memory and tasks: nothing in the brand changes, so it runs, from any surface and for their own
  // agent too. Promoting a note into brand knowledge is write_knowledge, and handing a task to someone is delegate.
  if (cls === "personal") return { verdict: "auto", reasons: ["Only your own notes and tasks change, so it runs"] };

  // Direct edits: only the owner, by hand, on the web. Their own agent and AI apps still ask (see ALWAYS_ASK),
  // because an agent may have read something untrustworthy. Hard rules above still apply to everyone.
  if (cls === "write_knowledge" && ctx.actor.kind === "person" && ctx.surface === "web") {
    return roleCan(ctx.role, "approve_action")
      ? { verdict: "auto", reasons: ["You changed it yourself, and the owner makes changes like this directly"] }
      : { verdict: "ask", reasons: ["Only the owner makes changes like this directly, so this goes to them to approve"] };
  }

  const reasons: string[] = [];
  const setting = policy.overrides[cls];
  let verdict: Verdict = setting?.mode ?? DEFAULT_MODES[cls];
  reasons.push(setting ? `Your brand policy (v${setting.version}) sets ${CLASS_NAMES[cls]} to ${MODE_NAMES[verdict]}` : `${cap(CLASS_NAMES[cls])} ${MODE_NAMES_DEFAULT[verdict]}`);

  if (verdict === "block") return { verdict: "block", rule: `policy:${cls}`, reasons };

  if (ALWAYS_ASK.includes(cls) && verdict === "auto") {
    verdict = "ask";
    reasons.push(FLOOR_REASONS[cls]!);
  }

  if (cls === "instant_tool" && verdict === "auto") {
    const limit = setting?.limits.dailyCredits ?? DEFAULT_DAILY_INSTANT_CREDITS;
    if (policy.instantCreditsToday + action.estCredits > limit) {
      verdict = "ask";
      reasons.push(`Over the daily limit of ${limit} credits for instant tools (${policy.instantCreditsToday} used today)`);
    }
  }

  if (cls === "post_gig" && verdict === "ask") {
    const under = setting?.limits.autoUnderCredits;
    if (under !== undefined && action.estCredits <= under) {
      verdict = "auto";
      reasons.push(`Under the brand's auto-approve limit of ${under} credits`);
    }
  }

  if (writes && ctx.surface === "mcp" && verdict === "auto") {
    verdict = raise(verdict);
    reasons.push("Changes made from a connected AI app always need approval");
  }
  if (writes && ctx.tainted && verdict === "auto") {
    verdict = raise(verdict);
    reasons.push("This run read outside content (a web page, email or gig evidence), so changes need approval");
  }

  return { verdict: verdict as "auto" | "ask", reasons };
}
