import type { ApprovalGate } from "./tools";
import type { Ctx, Visibility } from "./ctx";

/**
 * M0: the one write path. runTool() = evaluate → (auto: execute | ask: create approval, pause | block: refuse)
 * → audit() → emit(); trace() and the meter wrap every step. Surfaces and the runtime call this, never handlers.
 */

export type ToolOutcome =
  /** `visibility` is the tool's declared ceiling; the runtime narrows it to the strictest of the run's inputs. */
  | { status: "done"; actionId?: string; output: unknown; visibility: Visibility }
  | { status: "pending_approval"; actionId: string; approvalId: string }
  | { status: "blocked"; actionId: string; rule: string; reasons: string[] }
  /** The handler threw or returned output that broke its schema. Nothing it wrote was kept. */
  | { status: "failed"; actionId?: string; error: string }
  | { status: "denied"; reason: "unknown_tool" | "scope" | "surface" | "people_only" | "role" | "invalid_input" | "secret"; message: string };

export interface ToolRunner {
  run(name: string, input: unknown, ctx: Ctx, opts: { idempotencyKey: string }): Promise<ToolOutcome>;
  /** Runs an action after its approval. Safe to call twice: the second call returns the first result. */
  executeApproved(actionId: string, ctx: Ctx): Promise<ToolOutcome>;
  /** The input list of a batch tool the owner may approve item by item (ToolSpec.batch), or undefined. */
  batchKeyOf(tool: string): string | undefined;
  /** The tool's approvalGate for a request, or nothing to check. `db` is the decision's transaction. */
  approvalGate(tool: string, db: unknown, action: { id: string; input: Record<string, unknown> }): Promise<ApprovalGate>;
}
