import type { BetaMessageParam, BetaTool, BetaToolResultBlockParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { Visibility } from "@/lib/contracts";

/**
 * What the model sees during one run, stored on runs.transcript (under row-level security).
 * Append-only: system and tools are fixed when the run starts and messages are only ever added, never
 * edited, so a run can pause for days and continue with the same prefix (prompt cache and thinking intact).
 */
export type Transcript = {
  v: 1;
  promptVersion: string;
  model: string;
  system: string;
  tools: BetaTool[];
  messages: BetaMessageParam[];
  /** Model turns completed. Steps check it so a step that runs twice after a crash doesn't repeat a call. */
  turns: number;
  /** Tool turns completed, by the same rule. */
  toolTurns: number;
  lastStop: string | null;
  /** While paused: results already in hand, and the tool calls waiting for a decision. */
  held: { results: BetaToolResultBlockParam[]; pending: Pending[] } | null;
  /** Strictest visibility of anything the run has read; the reply inherits it. */
  visibility: Visibility;
};

export type Pending = { toolUseId: string; actionId: string; approvalId: string };

export const asTranscript = (raw: unknown) => raw as Transcript | null;
