import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { BetaContentBlock, BetaMessageParam, BetaTool, BetaUsage } from "@anthropic-ai/sdk/resources/beta/messages/messages";

/**
 * The model adapter (M4). The runtime only sees this interface, so a run can be driven by Claude,
 * by the scripted fake in tests, or later by another provider, without touching the loop.
 */

export type ModelRequest = { system: string; tools: BetaTool[]; messages: BetaMessageParam[] };
export type ModelResponse = {
  /** The assistant turn exactly as the API returned it (thinking blocks included): append it unchanged. */
  content: BetaContentBlock[];
  stopReason: string | null;
  model: string;
  usage: Pick<BetaUsage, "input_tokens" | "output_tokens"> & Partial<BetaUsage>;
};
export interface ModelAdapter {
  readonly name: string;
  complete(req: ModelRequest): Promise<ModelResponse>;
}

export const DEFAULT_MODEL = "claude-opus-5-5";

/**
 * Claude through the Messages API. Choices:
 * - Adaptive thinking at medium effort (Opus 5.5's default, set explicitly so it doesn't drift).
 * - Server-side refusal fallback ("default" routing): a declined turn is retried on a fallback model in the same call.
 * - Thinking blocks are bound to the exact prefix that produced them. Transcripts are append-only, so this
 *   shouldn't trigger; if a bug ever edits history, `drop_block` drops the stale thinking instead of failing the run.
 * - Automatic prompt caching: system prompt and tools are stable within a run, so later turns read them from cache.
 */
export function anthropicModel(opts: { model?: string; client?: Anthropic } = {}): ModelAdapter {
  const client = opts.client ?? new Anthropic();
  const model = opts.model ?? process.env.AGENT_MODEL ?? DEFAULT_MODEL;
  return {
    name: model,
    async complete({ system, tools, messages }) {
      const res = await client.beta.messages
        .stream({
          model,
          max_tokens: 16000,
          betas: ["server-side-fallback-2026-07-01", "thinking-binding-controls-2026-08-01"],
          fallbacks: "default",
          thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } },
          output_config: { effort: "medium" },
          cache_control: { type: "ephemeral" },
          system,
          tools,
          messages,
        })
        .finalMessage();
      return { content: res.content, stopReason: res.stop_reason, model: res.model, usage: res.usage };
    },
  };
}

export type ScriptedTurn =
  | { text: string }
  | { tools: { name: string; input: Record<string, unknown> }[]; text?: string };

/**
 * A model that plays back a script, one turn per call: for tests, and for trying the app without an API key
 * (AGENT_MODEL=fake). Each call also records the request, so tests can check what the model was shown.
 */
export function scriptedModel(turns: ScriptedTurn[] | ((req: ModelRequest, n: number) => ScriptedTurn)) {
  const requests: ModelRequest[] = [];
  let n = 0;
  const adapter: ModelAdapter & { requests: ModelRequest[] } = {
    name: "fake",
    requests,
    async complete(req) {
      requests.push(structuredClone(req));
      const turn = typeof turns === "function" ? turns(req, n) : turns[n];
      n += 1;
      if (!turn) throw new Error(`The scripted model has no turn ${n}`);
      const content: BetaContentBlock[] = [];
      if (turn.text) content.push({ type: "text", text: turn.text, citations: null } as BetaContentBlock);
      const calls = "tools" in turn ? turn.tools : [];
      calls.forEach((t, i) =>
        content.push({ type: "tool_use", id: `toolu_fake_${n}_${i}`, name: t.name, input: t.input } as BetaContentBlock),
      );
      return { content, stopReason: calls.length ? "tool_use" : "end_turn", model: "fake", usage: { input_tokens: 0, output_tokens: 0 } };
    },
  };
  return adapter;
}

/**
 * The fake used when AGENT_MODEL=fake, to click through the product without an API key. It knows two moves:
 * "Our one-liner is: …" proposes a brief edit (which waits for approval); anything else reads the brand context.
 */
export function demoModel(): ModelAdapter {
  return scriptedModel((req) => {
    const last = req.messages.at(-1);
    const blocks = Array.isArray(last?.content) ? last.content : [];
    const result = blocks.find((b) => b.type === "tool_result");
    if (result && result.type === "tool_result") {
      const text = typeof result.content === "string" ? result.content : "";
      return { text: result.is_error ? `(Fake model) That didn't go through: ${text}` : "(Fake model) Done. Set AGENT_MODEL and an API key to talk to Claude." };
    }
    const said = typeof last?.content === "string" ? last.content : "";
    const oneLiner = /one-liner(?: is)?:\s*(.+)/i.exec(said)?.[1]?.trim();
    if (oneLiner) return { text: "I'll put that in the brief.", tools: [{ name: "update_brief", input: { fields: { oneLiner } } }] };
    return { tools: [{ name: "get_brand_context", input: {} }] };
  });
}

export function defaultModel(): ModelAdapter {
  return process.env.AGENT_MODEL === "fake" ? demoModel() : anthropicModel();
}
