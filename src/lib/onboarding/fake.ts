import "server-only";
import { and, eq } from "drizzle-orm";
import { schema } from "@/db";
import type { ConnectorService, Ctx, KnowledgeService, OnboardingService, OnboardingStep, ToolRunner } from "@/lib/contracts";
import { agentCtx, InvalidStateError, withBrand } from "@/lib/core";
import { isFilled, isUsable, type BriefFieldKey, type BriefFields } from "@/lib/knowledge";

/**
 * M10 fake (P0-17). nextStep() reads the real brief and beliefs and M6's connections. draftFromSources() drafts
 * brief fields from what M6 synced into M2 (first sentence of the best hit per field, where Phase 1 asks a model)
 * and proposes them through the real write path, so the draft is an Action that waits for the owner.
 */

/** Words that find each field's evidence in synced documents. */
const DRAFT_QUERIES: Partial<Record<BriefFieldKey, string>> = {
  oneLiner: "brand sells product about",
  customer: "customer customers buyers renters who",
  positioning: "positioning different unlike competitors",
  price: "price retail $",
};

const firstSentence = (text: string, max: number) => (text.match(/^[^.!?\n]+[.!?]?/)?.[0] ?? text).trim().slice(0, max);

export function createFakeOnboarding(deps: { knowledge: KnowledgeService; connectors: ConnectorService; runner: ToolRunner }): OnboardingService {
  return {
    async nextStep(ctx: Ctx): Promise<OnboardingStep> {
      const brief = await deps.knowledge.getBrief(ctx);
      const fields = brief.fields as BriefFields;
      if (!isFilled(fields.oneLiner)) return "describe_idea";
      if (!isUsable(fields)) return "draft_brief";
      const beliefs = await withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, (tx) =>
        tx.select({ id: schema.beliefs.id }).from(schema.beliefs).where(and(eq(schema.beliefs.brandId, ctx.brandId), eq(schema.beliefs.active, true))).limit(1),
      );
      if (!beliefs.length) return "set_beliefs";
      const store = (await deps.connectors.list(ctx)).find((c) => c.id === "shopify");
      if (!store?.connected) return "connect_store";
      return "done";
    },

    async draftFromSources(ctx: Ctx) {
      const synced = (await deps.connectors.list(ctx)).filter((c) => c.connected && c.lastSyncedAt);
      if (!synced.length) throw new InvalidStateError("Connect and sync a source first: there's nothing to draft from");
      const brief = await deps.knowledge.getBrief(ctx);
      const draft: Record<string, string> = {};
      for (const [field, query] of Object.entries(DRAFT_QUERIES)) {
        const [hit] = await deps.knowledge.search(query, ctx, { limit: 1 });
        if (hit && !isFilled((brief.fields as Record<string, unknown>)[field])) draft[field] = firstSentence(hit.text, field === "oneLiner" ? 300 : 2000);
      }
      if (!Object.keys(draft).length) throw new InvalidStateError("The synced sources didn't say enough to draft the brief");

      const out = await deps.runner.run(
        "update_brief",
        { fields: draft, baseVersion: brief.version, reason: "Drafted from your connected sources during onboarding" },
        agentCtx(ctx, "onboarding"),
        // One draft per brief version: asking again returns the same request.
        { idempotencyKey: `onboarding-draft:${ctx.brandId}:v${brief.version}` },
      );
      if (out.status === "denied") throw new InvalidStateError(out.message);
      if (!out.actionId) throw new InvalidStateError(out.status === "failed" ? out.error : "The draft wasn't recorded");
      return { actionId: out.actionId };
    },
  };
}
