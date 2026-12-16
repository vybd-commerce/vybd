import "server-only";
import { and, eq, sql as dsql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { AgentRuntime, Ctx, RunView, StartRunInput } from "@/lib/contracts";
import { audit, emit, InvalidStateError, NotFoundError, withBrand } from "@/lib/core";
import type { Dispatcher } from "./dispatch";
import type { RunIds } from "./engine";
import { asTranscript } from "./transcript";

/**
 * The runtime as surfaces see it (contracts/runtime.ts): start a run, read it, cancel it, resume it.
 * Runs execute elsewhere (the worker, through the dispatcher); everything here returns at once.
 */
export function createRuntime({ dispatcher }: { dispatcher: Dispatcher }) {
  const runtime: AgentRuntime & {
    /** Wired to the approvals service: a decision on an action made inside a run resumes that run. */
    approvalDecided(e: { approvalId: string; runId: string; brandId: string }): Promise<void>;
    /** The worker's safety net: runs whose approvals are all decided but that never resumed. */
    readyToResume(): Promise<(RunIds & { key: string })[]>;
  } = {
    async startRun(input: StartRunInput, ctx: Ctx) {
      const message = input.message.trim();
      if (!message) throw new InvalidStateError("Say something first");
      const ids = await withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, async (tx) => {
        const [agent] = await tx.select().from(schema.agents).where(eq(schema.agents.id, input.agentId));
        if (!agent) throw new NotFoundError("Agent not found");
        let conversationId = input.conversationId;
        if (conversationId) {
          const [c] = await tx.select().from(schema.conversations).where(eq(schema.conversations.id, conversationId));
          if (!c) throw new NotFoundError("Conversation not found");
        } else {
          const [c] = await tx
            .insert(schema.conversations)
            .values({ brandId: ctx.brandId, agentId: agent.id, surface: ctx.surface, startedBy: ctx.principalId })
            .returning();
          conversationId = c.id;
        }
        await tx.insert(schema.messages).values({
          brandId: ctx.brandId,
          conversationId,
          role: "user",
          authorId: ctx.principalId,
          content: message,
        });
        const [run] = await tx
          .insert(schema.runs)
          .values({
            brandId: ctx.brandId,
            agentId: agent.id,
            conversationId,
            principalId: ctx.principalId,
            surface: ctx.surface,
            depth: ctx.depth,
            tainted: ctx.tainted,
          })
          .returning();
        const actor = { kind: "agent" as const, id: agent.id };
        await audit(tx, { brandId: ctx.brandId, principalId: ctx.principalId, actor, event: "runtime.run.started", runId: run.id, refs: { conversationId } });
        await emit(tx, { name: "runtime.run.started", brandId: ctx.brandId, actor, payload: { runId: run.id, conversationId } });
        return { runId: run.id, brandId: ctx.brandId, principalId: ctx.principalId, conversationId };
      });
      await dispatcher.start(ids);
      return { runId: ids.runId, conversationId: ids.conversationId };
    },

    async getRun(runId, ctx) {
      return withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, async (tx) => {
        const [run] = await tx.select().from(schema.runs).where(eq(schema.runs.id, runId));
        if (!run) return null;
        const pending = asTranscript(run.transcript)?.held?.pending[0];
        const view: RunView = {
          id: run.id,
          status: run.status,
          tainted: run.tainted,
          ...(run.status === "waiting" && pending && { waitingFor: { kind: "approval" as const, approvalId: pending.approvalId } }),
        };
        return view;
      });
    },

    async cancelRun(runId, ctx) {
      await withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, async (tx) => {
        const [run] = await tx
          .update(schema.runs)
          .set({ status: "cancelled", finishedAt: new Date(), updatedAt: new Date() })
          .where(and(eq(schema.runs.id, runId), dsql`${schema.runs.status} in ('running', 'waiting')`))
          .returning();
        if (!run) return;
        await audit(tx, { brandId: run.brandId, principalId: ctx.principalId, actor: ctx.actor, event: "runtime.run.cancelled", runId });
        await emit(tx, { name: "runtime.run.cancelled", brandId: run.brandId, actor: ctx.actor, payload: { runId } });
      });
    },

    async resumeRun(runId, signal) {
      if (signal.kind !== "approval") throw new Error("Only approvals resume runs in Phase 0");
      const ids = await runIdsOf(runId);
      if (ids) await dispatcher.resume(ids, `resume-${signal.approvalId}`);
    },

    async approvalDecided(e) {
      const ids = await runIdsOf(e.runId);
      if (ids) await dispatcher.resume(ids, `resume-${e.approvalId}`);
    },

    async readyToResume() {
      const rows = await db.execute<{ run_id: string; brand_id: string; principal_id: string; updated_at: string }>(
        dsql`select * from runs_ready_to_resume()`,
      );
      // One key per pause, so repeated sweeps of the same paused run start one resume.
      return rows.map((r) => ({
        runId: r.run_id,
        brandId: r.brand_id,
        principalId: r.principal_id,
        key: `resume-${r.run_id}-${new Date(r.updated_at).getTime()}`,
      }));
    },

    async delegate() {
      throw new Error("Delegation arrives in Phase 1");
    },
  };

  /** A run's ids without a brand context: the same narrow lookup the sweep uses, for one run. */
  async function runIdsOf(runId: string): Promise<RunIds | null> {
    const rows = await db.execute<{ run_id: string; brand_id: string; principal_id: string }>(
      dsql`select * from runs_ready_to_resume() where run_id = ${runId}`,
    );
    return rows[0] ? { runId: rows[0].run_id, brandId: rows[0].brand_id, principalId: rows[0].principal_id } : null;
  }

  return runtime;
}
