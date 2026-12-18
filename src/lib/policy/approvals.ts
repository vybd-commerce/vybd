import "server-only";
import { and, eq, sql as dsql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import { APPROVAL_REMIND_AFTER_HOURS, type ApprovalItem, type ApprovalService, type Ctx, type DecideResult, type MemberRole, type ToolRunner } from "@/lib/contracts";
import { appUrl, audit, emit, ForbiddenError, InvalidStateError, NotFoundError, sendMail, withBrand, type Mail } from "@/lib/core";
import { roleCan } from "@/lib/identity";

/**
 * M3's approvals inbox. The runner creates an approval when policy says *ask*; this service decides it.
 * Only the owner decides (2026-12-17). Requests stay open until then; the worker's sweep (remindOwners)
 * emails the owner once a request has waited APPROVAL_REMIND_AFTER_HOURS.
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
          .where(and(eq(schema.approvals.decision, "pending"), seesAll ? undefined : eq(schema.actions.principalId, ctx.principalId)))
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
            createdAt: approval.createdAt,
          }),
        );
      });
    },

    async decide(approvalId, decision, ctx, note, opts) {
      const scope = { brandId: ctx.brandId, userId: ctx.principalId };
      const decided = await withBrand(scope, async (tx) => {
        // Lock: two clicks at once are decided one after the other.
        const [row] = await tx.select().from(schema.approvals).where(eq(schema.approvals.id, approvalId)).for("update");
        if (!row) throw new NotFoundError("Approval not found");
        const [action] = await tx.select().from(schema.actions).where(eq(schema.actions.id, row.actionId));

        if (!roleCan(ctx.role, "approve_action")) throw new ForbiddenError("Only the brand's owner can decide this");

        if (row.decision !== "pending") {
          if (row.decision === decision) return { action, repeat: true as const };
          throw new InvalidStateError(`This approval was already ${row.decision}`);
        }

        // A step that must come first (a teammate's second look) can hold the approval, or rule some items out.
        let only = opts?.only;
        if (decision === "approved") {
          const gate = await runner.approvalGate(action.tool, tx, { id: action.id, input: action.input });
          if (gate.blocked) throw new InvalidStateError(gate.blocked);
          if (gate.exclude?.length) {
            const key = runner.batchKeyOf(action.tool);
            const all = key && Array.isArray(action.input[key]) ? (action.input[key] as unknown[]).map((_, n) => n) : [];
            only = (only ?? all).filter((n) => !gate.exclude!.includes(n));
            if (!only.length) throw new InvalidStateError("Nothing left to approve: everything ticked was struck in the second look. Reject the request instead.");
          }
        }

        // Part of a batch: check the choice before anything is recorded, then keep what runs beside the request.
        const part = decision === "approved" && only ? partOf(runner.batchKeyOf(action.tool), action.input, only) : null;
        if (part) await tx.update(schema.actions).set({ approvedInput: part.input }).where(eq(schema.actions.id, action.id));

        const at = now();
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
          refs: part ? { approvalId: row.id, approvedItems: part.kept, leftOutItems: part.leftOut, of: part.of } : { approvalId: row.id },
        });
        await emit(tx, {
          name: `policy.approval.${decision}`,
          brandId: ctx.brandId,
          actor: ctx.actor,
          payload: { approvalId: row.id, actionId: action.id },
        });
        return { action };
      });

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
 * The part of a batch request the owner approved: the items at `only` (positions from 0), in their original order.
 * Null when it's all of them (the whole request runs as asked). Refuses anything that isn't a real, non-empty choice.
 */
function partOf(key: string | undefined, input: Record<string, unknown>, only: number[]) {
  const list = key ? input[key] : undefined;
  if (!key || !Array.isArray(list)) throw new InvalidStateError("This request can't be approved in part; approve or reject all of it");
  const picked = new Set(only);
  if (!picked.size) throw new InvalidStateError("Pick at least one item to approve, or reject the request");
  for (const n of picked) {
    if (!Number.isInteger(n) || n < 0 || n >= list.length) throw new InvalidStateError(`There's no item ${n + 1} in this request`);
  }
  if (picked.size === list.length) return null;
  const kept = [...picked].sort((a, b) => a - b);
  return {
    input: { ...input, [key]: kept.map((n) => list[n]) },
    kept,
    leftOut: list.map((_, n) => n).filter((n) => !picked.has(n)),
    of: list.length,
  };
}

/**
 * Reminds owners of requests that have waited APPROVAL_REMIND_AFTER_HOURS: one email per owner per brand,
 * once per request. Requests stay open after it. Runs through a SECURITY DEFINER function (drizzle/0008)
 * because a sweep has no single brand context; the function marks each request reminded, so a repeat sends
 * nothing new. If an email fails, the request stays marked: a missed reminder beats a flood of them.
 */
export async function remindOwners(at: Date = new Date(), send: (m: Mail) => Promise<void> = sendMail) {
  const rows = await db.execute<{ brand_id: string; brand_name: string; owner_email: string; waiting: number }>(
    dsql`select * from due_approval_reminders(${at.toISOString()}::timestamp)`,
  );
  for (const r of rows) {
    const n = Number(r.waiting);
    const what = n === 1 ? "1 request is" : `${n} requests are`;
    await send({
      to: r.owner_email,
      subject: `${r.brand_name}: ${what} waiting for you`,
      text:
        `${what} waiting for your approval in ${r.brand_name}, some for ${APPROVAL_REMIND_AFTER_HOURS} hours or more. ` +
        `Nothing changes until you decide, and they stay open until you do.\n\n` +
        `${appUrl()}/brands/${r.brand_id}/approvals`,
    }).catch((err) => console.error(`[approvals] reminder to ${r.owner_email} failed`, err));
  }
  return rows.map((r) => ({ brandId: r.brand_id, ownerEmail: r.owner_email, waiting: Number(r.waiting) }));
}
