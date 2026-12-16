/**
 * Model prices (USD per million tokens), from Anthropic's published list. Used for trace costs now and the
 * credit meter (P0-14). Cache writes are the 5-minute kind, priced at 1.25x input; cache reads as listed.
 * Re-check against https://platform.claude.com/docs/en/about-claude/pricing when models change.
 */
const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
  fake: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

export type TokenUsage = { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number };
export type Cost = { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };

/** Cost of one model call, or null for a model we have no price for (the trace then shows tokens only). */
export function priceUsd(model: string, u: TokenUsage): Cost | null {
  const p = PRICES[model];
  if (!p) return null;
  const per = (tokens: number | undefined, rate: number) => ((tokens ?? 0) * rate) / 1_000_000;
  const c = {
    input: per(u.inputTokens, p.input),
    output: per(u.outputTokens, p.output),
    cacheRead: per(u.cacheReadTokens, p.cacheRead),
    cacheWrite: per(u.cacheWriteTokens, p.cacheWrite),
  };
  return { ...c, total: c.input + c.output + c.cacheRead + c.cacheWrite };
}
