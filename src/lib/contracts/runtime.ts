import type { Ctx } from "./ctx";

/** M4: the agent runtime. Runs are durable: they can wait for an approval or a job and resume (rule 13). */

export const RUN_STATUSES = ["running", "waiting", "done", "failed", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export interface StartRunInput {
  agentId: string;
  message: string;
  conversationId?: string;
}

export type ResumeSignal =
  | { kind: "approval"; approvalId: string; decision: "approved" | "rejected" | "expired" }
  | { kind: "job"; jobId: string; status: string };

export interface RunView {
  id: string;
  status: RunStatus;
  waitingFor?: { kind: "approval"; approvalId: string } | { kind: "job"; jobId: string };
  tainted: boolean;
}

export interface DelegateInput {
  toAgentId: string;
  task: string;
  due?: Date;
}

export interface AgentRuntime {
  /** Starts a run and returns at once; progress arrives as events. */
  startRun(input: StartRunInput, ctx: Ctx): Promise<{ runId: string; conversationId: string }>;
  resumeRun(runId: string, signal: ResumeSignal): Promise<void>;
  cancelRun(runId: string, ctx: Ctx): Promise<void>;
  getRun(runId: string, ctx: Ctx): Promise<RunView | null>;
  /** Hands a task to another agent; fails past MAX_DELEGATION_DEPTH. Context is cut to what the assignee may see. */
  delegate(input: DelegateInput, ctx: Ctx): Promise<{ taskId: string }>;
}
