import "server-only";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { schema, type Tx } from "@/db";
import { ACTION_CLASSES, VERDICTS, type ActionClass, type PolicyEngine } from "@/lib/contracts";
import { withBrand } from "@/lib/core";
import { decide, type BrandPolicy, type ClassSetting } from "./decide";
import { RULE_CHECK, type HardRule } from "./rules";

const LIMITS = z
  .object({ dailyCredits: z.number().nonnegative().optional(), autoUnderCredits: z.number().nonnegative().optional() })
  .catch({});

/** Loads what decide() needs for one brand, inside its brand transaction (row-level security applies). */
export async function loadBrandPolicy(tx: Tx, brandId: string): Promise<BrandPolicy> {
  // Newest version per class wins.
  const rows = await tx
    .select()
    .from(schema.policies)
    .where(eq(schema.policies.brandId, brandId))
    .orderBy(desc(schema.policies.version));
  const overrides: Partial<Record<ActionClass, ClassSetting>> = {};
  for (const r of rows) {
    if (overrides[r.actionClass] || !ACTION_CLASSES.includes(r.actionClass) || !VERDICTS.includes(r.mode)) continue;
    overrides[r.actionClass] = { mode: r.mode, version: r.version, limits: LIMITS.parse(r.limits) };
  }

  const beliefRows = await tx
    .select()
    .from(schema.beliefs)
    .where(and(eq(schema.beliefs.brandId, brandId), eq(schema.beliefs.kind, "rule"), eq(schema.beliefs.active, true)));
  const rules: HardRule[] = [];
  for (const b of beliefRows) {
    if (!b.check) continue; // judged rule: flags only, not checked here
    const check = RULE_CHECK.safeParse(b.check);
    if (check.success) rules.push({ id: b.id, text: b.text, check: check.data });
    else console.warn(`[policy] belief ${b.id} has an unreadable check; it is not enforced`);
  }

  const [used] = await tx
    .select({ credits: sql<string>`coalesce(sum(${schema.actions.estCredits}), 0)` })
    .from(schema.actions)
    .where(
      and(
        eq(schema.actions.brandId, brandId),
        eq(schema.actions.actionClass, "instant_tool"),
        eq(schema.actions.status, "executed"),
        gte(schema.actions.createdAt, sql`date_trunc('day', now() at time zone 'utc')`),
      ),
    );

  return { overrides, rules, instantCreditsToday: Number(used.credits) };
}

/** M3's evaluate(): loads the brand's policy, then decides. No side effects. */
export function createPolicyEngine(): PolicyEngine {
  return {
    async evaluate(action, ctx) {
      const policy = await withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, (tx) => loadBrandPolicy(tx, ctx.brandId));
      return decide(action, ctx, policy);
    },
  };
}
