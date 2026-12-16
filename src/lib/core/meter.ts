import "server-only";
import { eq, sql as dsql } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import type { Ctx, Meter, Usage } from "@/lib/contracts";
import { withBrand } from "./tenant";

/**
 * M0 meter (P0-14): every model call and every paid tool call becomes a usage event and a debit on the brand's
 * credit ledger, in the same transaction as the work it pays for, so a step that runs twice can't charge twice.
 *
 * 1 credit = $0.01 of cost (a placeholder until pricing is set, docs/pricing.md). The ledger isn't enforced
 * in Phase 0: balances may go negative; the daily limit for instant tools is the only spending brake.
 */
export const CREDITS_PER_USD = 100;

export const creditsFor = (costUsd: number) => Math.round(costUsd * CREDITS_PER_USD * 10_000) / 10_000;

type Recorded = { usageEventId: string; credits: number };

/** Records usage inside the caller's brand transaction. Use this from code that already holds one. */
export async function recordUsage(tx: Tx, brandId: string, u: Usage & { credits?: number }): Promise<Recorded> {
  const credits = u.credits ?? creditsFor(u.costUsd);
  const [event] = await tx
    .insert(schema.usageEvents)
    .values({
      brandId,
      runId: u.runId ?? null,
      kind: u.kind,
      model: u.model ?? null,
      inputTokens: u.inputTokens ?? 0,
      outputTokens: u.outputTokens ?? 0,
      cacheReadTokens: u.cacheReadTokens ?? 0,
      cacheWriteTokens: u.cacheWriteTokens ?? 0,
      costUsd: u.costUsd.toFixed(6),
      credits: credits.toFixed(4),
    })
    .returning({ id: schema.usageEvents.id });
  if (credits > 0) {
    await tx.insert(schema.creditLedger).values({ brandId, delta: (-credits).toFixed(4), reason: "usage", usageEventId: event.id });
  }
  return { usageEventId: event.id, credits };
}

/** The brand's balance: grants and purchases minus usage. */
export async function creditBalance(tx: Tx, brandId: string): Promise<number> {
  const [r] = await tx
    .select({ total: dsql<string>`coalesce(sum(${schema.creditLedger.delta}), 0)` })
    .from(schema.creditLedger)
    .where(eq(schema.creditLedger.brandId, brandId));
  return Number(r.total);
}

/** The contract's Meter, for callers outside a transaction. */
export const meter: Meter = {
  async record(usage: Usage, ctx: Ctx) {
    const r = await withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, (tx) => recordUsage(tx, ctx.brandId, { ...usage, runId: usage.runId ?? ctx.runId }));
    return { credits: r.credits };
  },
};
