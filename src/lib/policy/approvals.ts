import "server-only";
import { and, eq, gt, or, sql as dsql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import type { ApprovalItem, ApprovalService, Ctx, DecideResult, MemberRole, ToolRunner } from "@/lib/contracts";
import { audit, emit, ForbiddenError, InvalidStateError, NotFoundError, withBrand } from "@/lib/core";
import { roleCan } from "@/lib/identity";

/**
 * M3's approvals inbox. The runner creates an approval when policy says *ask*; this service decides it.
 * Owners and admins may approve; so may the backup approver named on the request. Approvals expire after
 * 72 h: at decision time, and by the sweep (expireDueApprovals), which the worker runs on a schedule (P0-11).
 */

/** A decided approval whose action belongs to an agent run: the runtime resumes the run. */
export type DecidedEvent = { approvalId: string; actionId: string; runId: string; brandId: string };
type Deps = {
  runner: ToolRunner;
  now?: () => Date;
  /** Called after a decision commits (and after an approved action ran), for actions made inside a run. */
  onDecided?: (e: DecidedEvent) => Promise<void>;
};

async function roleOf(tx: Tx, brandId: string, userId: string): Promise<MemberRole | null> {
  const [m] = await tx
    .select({ role: schema.members.role })
    .from(schema.members)
    .where(and(eq(schema.members.brandId, brandId), eq(schema.members.userId, userId)));
  return m?.role ?? null;
}

export function createApprovalService({ runner, now = () => new Date(), onDecided }: Deps): ApprovalService {
  // The decision is already saved; if resuming fails here, the worker's sweep resumes the run later.
  async function notify(approvalId: string, action: { id: string; runId: string | null; brandId: string }) {
    if (!onDecided || !action.runId) return;
    await onDecided({ approvalId, actionId: action.id, runId: action.runId, brandId: action.brandId }).catch((err) =>
      console.error("[approvals] couldn't resume the run; the sweep will", err),
    );
  }

  return {
    async listPending(ctx) {
      return withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, async (tx) => {
        const seesAll = roleCan(ctx.role, "approve_action");
        const rows = await tx
          .select({ approval: schema.approvals, action: schema.actions })
          .from(schema.approvals)
          .innerJoin(schema.actions, eq(schema.actions.id, schema.approvals.actionId))
          .where(
            and(
              eq(schema.approvals.decision, "pending"),
              gt(schema.approvals.expiresAt, now()),
              seesAll
                ? undefined
                : or(eq(schema.actions.principalId, ctx.principalId), eq(schema.approvals.backupApproverId, ctx.principalId)),
            ),
          )
          .orderBy(schema.approvals.createdAt);
        return rows.map(
          ({ approval, action }): ApprovalItem => ({
            approvalId: approval.id,
            actionId: action.id,
            tool: action.tool,
            actionClass: action.actionClass,
            input: action.input,
            reasons: action.reasons,
            requestedBy: action.principalId,
            backupApproverId: approval.backupApproverId,
            createdAt: approval.createdAt,
            expiresAt: approval.expiresAt,
          }),
        );
      });
    },

    async decide(approvalId, decision, ctx, note) {
      const scope = { brandId: ctx.brandId, userId: ctx.principalId };
      const decided = await withBrand(scope, async (tx) => {
        // Lock: two clicks (or two approvers) at once are decided one after the other.
        const [row] = await tx.select().from(schema.approvals).where(eq(schema.approvals.id, approvalId)).for("update");
        if (!row) throw new NotFoundError("Approval not found");
        const [action] = await tx.select().from(schema.actions).where(eq(schema.actions.id, row.actionId));

        const isBackup = row.backupApproverId === ctx.principalId;
        if (!roleCan(ctx.role, "approve_action") && !isBackup) throw new ForbiddenError("Only an owner, an admin or the backup approver can decide this");

        if (row.decision !== "pending") {
          if (row.decision === decision) return { action, repeat: true as const };
          throw new InvalidStateError(`This approval was already ${row.decision}`);
        }

        const at = now();
        if (row.expiresAt <= at) {
          await tx.update(schema.approvals).set({ decision: "expired", decidedAt: at }).where(eq(schema.approvals.id, row.id));
          await tx.update(schema.actions).set({ status: "expired" }).where(eq(schema.actions.id, action.id));
          await audit(tx, {
            brandId: ctx.brandId,
            principalId: action.principalId,
            actor: { kind: "system", id: "approvals" },
            event: "policy.approval.expired",
            actionId: action.id,
            refs: { approvalId: row.id },
          });
          return { action, expired: true as const };
        }

        await tx
          .update(schema.approvals)
          .set({ decision, approverId: ctx.principalId, note: note ?? null, decidedAt: at })
          .where(eq(schema.approvals.id, row.id));
        await tx.update(schema.actions).set({ status: decision }).where(eq(schema.actions.id, action.id));
        await audit(tx, {
          brandId: ctx.brandId,
          principalId: action.principalId,
          actor: ctx.actor,
          event: `policy.approval.${decision}`,
          actionId: action.id,
          refs: { approvalId: row.id, asBackup: isBackup && !roleCan(ctx.role, "approve_action") },
        });
        await emit(tx, {
          name: `policy.approval.${decision}`,
          brandId: ctx.brandId,
          actor: ctx.actor,
          payload: { approvalId: row.id, actionId: action.id },
        });
        return { action };
      });

      if ("expired" in decided) {
        await notify(approvalId, decided.action);
        throw new InvalidStateError("This approval expired");
      }
      if (decision === "rejected") {
        await notify(approvalId, decided.action);
        return { decision: "rejected" } satisfies DecideResult;
      }

      // Run the action for the person who asked for it, with the approver recorded as the actor.
      const { principalRole, conversationId } = await withBrand(scope, async (tx) => {
        const role = await roleOf(tx, ctx.brandId, decided.action.principalId);
        const runId = decided.action.runId;
        const [run] = runId ? await tx.select({ c: schema.runs.conversationId }).from(schema.runs).where(eq(schema.runs.id, runId)) : [];
        return { principalRole: role, conversationId: run?.c ?? undefined };
      });
      const runCtx: Ctx = Object.freeze({
        brandId: ctx.brandId,
        principalId: decided.action.principalId,
        role: principalRole ?? "member",
        actor: ctx.actor,
        // Where the change was asked for (an MCP edit stays an MCP edit), not where it was approved.
        surface: decided.action.surface,
        runId: decided.action.runId ?? undefined,
        conversationId,
        depth: 0,
        tainted: false,
      });
      const outcome = await runner.executeApproved(decided.action.id, runCtx);
      await notify(approvalId, decided.action);
      return { decision: "approved", outcome } satisfies DecideResult;
    },
  };
}

/**
 * Expires every pending approval past its deadline, in every brand, and marks its action expired.
 * Runs through a SECURITY DEFINER function (drizzle/0004) because a sweep has no single brand context.
 */
export async function expireDueApprovals(at: Date = new Date()) {
  const rows = await db.execute<{ approval_id: string; action_id: string; brand_id: string }>(
    dsql`select * from expire_due_approvals(${at.toISOString()}::timestamp)`,
  );
  if (rows.length) {
    await db.transaction(async (tx) => {
      for (const r of rows) {
        await emit(tx, {
          name: "policy.approval.expired",
          brandId: r.brand_id,
          actor: { kind: "system", id: "approval-sweeper" },
          payload: { approvalId: r.approval_id, actionId: r.action_id },
        });
      }
    });
  }
  return rows.map((r) => ({ approvalId: r.approval_id, actionId: r.action_id, brandId: r.brand_id }));
}
