import "server-only";
import { and, eq } from "drizzle-orm";
import { schema } from "@/db";
import type { BillingService, Ctx } from "@/lib/contracts";
import { InvalidStateError, creditBalance, withBrand } from "@/lib/core";

/**
 * M9 (P0-17): BillingService on the real credit ledger (credit_ledger, under RLS). Model calls and paid tools
 * already write the ledger through the meter (src/lib/core/meter.ts); this is the read side and explicit
 * charges. Stripe (seats, top-ups) and enforcing a positive balance come in Phase 1.
 */

export interface Billing extends BillingService {
  /** Adds credits: the plan's monthly grant or a top-up. Stripe calls this in Phase 1; the seed calls it now. */
  grant(ctx: Ctx, credits: number, note: string): Promise<void>;
}

const scope = (ctx: Ctx) => ({ brandId: ctx.brandId, userId: ctx.principalId });

function checkAmount(credits: number) {
  if (!Number.isFinite(credits) || credits <= 0) throw new InvalidStateError("Credits must be a positive number");
}

export function createBillingService(): Billing {
  const balance = async (ctx: Ctx) => ({ credits: await withBrand(scope(ctx), (tx) => creditBalance(tx, ctx.brandId)) });
  return {
    balance,

    async hasCredits(ctx, credits) {
      return (await balance(ctx)).credits >= credits;
    },

    async charge(ctx, credits, reason, ref) {
      checkAmount(credits);
      await withBrand(scope(ctx), async (tx) => {
        // A charge with a ref happens once: a retried request finds the first row and stops.
        if (ref) {
          const [done] = await tx
            .select({ id: schema.creditLedger.id })
            .from(schema.creditLedger)
            .where(and(eq(schema.creditLedger.reason, reason), eq(schema.creditLedger.note, ref)))
            .limit(1);
          if (done) return;
        }
        await tx.insert(schema.creditLedger).values({ brandId: ctx.brandId, delta: (-credits).toFixed(4), reason, note: ref ?? null });
      });
    },

    async grant(ctx, credits, note) {
      checkAmount(credits);
      await withBrand(scope(ctx), (tx) => tx.insert(schema.creditLedger).values({ brandId: ctx.brandId, delta: credits.toFixed(4), reason: "grant", note }));
    },
  };
}
