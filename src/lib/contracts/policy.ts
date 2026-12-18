import type { Ctx } from "./ctx";
import type { ToolOutcome } from "./runner";
import type { ActionClass } from "./tools";

/** M3: beliefs and policy. Every change goes through evaluate() before it runs (rule 4). */

export const VERDICTS = ["auto", "ask", "block"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** Defaults from the tech doc. Brands override them per class; hard rules always win. */
export const DEFAULT_MODES: Readonly<Record<ActionClass, Verdict>> = {
  read: "auto",
  draft: "auto",
  instant_tool: "auto", // up to the daily credit limit, then ask
  delegate: "auto",
  write_knowledge: "ask",
  paid_job: "ask",
  post_gig: "ask",
  connector_write: "ask",
  personal: "auto",
};

/** Requests stay open until the owner decides; after this long the owner gets one reminder email. */
export const APPROVAL_REMIND_AFTER_HOURS = 72;

export interface ProposedAction {
  tool: string;
  actionClass: ActionClass;
  input: Record<string, unknown>;
  estCredits: number;
  /** Same key, same action: retries and resumed runs never apply a change twice. */
  idempotencyKey: string;
}

export type PolicyDecision =
  | { verdict: "auto"; reasons: string[] }
  | { verdict: "ask"; reasons: string[] }
  | { verdict: "block"; rule: string; reasons: string[] };

export interface PolicyEngine {
  /**
   * Pure decision, no side effects. Raises to at least ask when ctx.tainted or ctx.surface is "mcp"
   * and the action writes; block when a hard rule fails.
   */
  evaluate(action: ProposedAction, ctx: Ctx): Promise<PolicyDecision>;
}

export type BeliefKind = "voice" | "value" | "rule";
export interface Belief {
  id: string;
  kind: BeliefKind;
  text: string;
  /** Deterministic rules can block; judged ones (voice, values) only flag. */
  check?: { type: "deterministic" | "judged" };
  version: number;
}

export interface BeliefService {
  beliefsFor(ctx: Ctx): Promise<Belief[]>;
}

export type ApprovalDecision = "approved" | "rejected";

/**
 * One approval card. Built by the system from the structured action (tool, input, reasons), never from
 * agent prose, so a persuasive agent can't dress up what it is asking for.
 */
export interface ApprovalItem {
  approvalId: string;
  actionId: string;
  tool: string;
  actionClass: ActionClass;
  input: Record<string, unknown>;
  reasons: string[];
  requestedBy: string;
  createdAt: Date;
}

export type DecideResult =
  | { decision: "rejected" }
  /** `outcome` is what running the approved action returned. */
  | { decision: "approved"; outcome: ToolOutcome };

export interface ApprovalService {
  /** The inbox: the owner sees every pending request; everyone else sees their own. Requests stay open until decided. */
  listPending(ctx: Ctx): Promise<ApprovalItem[]>;
  /** Safe to repeat: the same decision twice returns the first result and never runs the action twice. */
  /**
   * `only`: for a batch request, the positions (from 0) of the items approved; the rest are left out. All of them,
   * or none given, approves the whole request.
   */
  decide(approvalId: string, decision: ApprovalDecision, ctx: Ctx, note?: string, opts?: { only?: number[] }): Promise<DecideResult>;
}
