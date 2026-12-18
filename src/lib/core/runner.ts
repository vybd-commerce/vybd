import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { schema, type Tx } from "@/db";
import {
  APPROVAL_REMIND_AFTER_HOURS,
  estimateCredits,
  type Ctx,
  type PolicyDecision,
  type PolicyEngine,
  type ProposedAction,
  type ToolOutcome,
  type ToolRegistry,
  type ToolRunner,
  type Verdict,
} from "@/lib/contracts";
import { audit } from "./audit";
import { findSecrets } from "./guard";
import { CREDITS_PER_USD, recordUsage } from "./meter";
import { tracer } from "./trace";
import { InvalidStateError, NotFoundError } from "./errors";
import { emit } from "./events";
import { withBrand } from "./tenant";
import { visibleTo, type AppTool } from "./tools";

/**
 * The one write path (system-main rule 4):
 *   tool → evaluate() → auto: execute | ask: action + approval, pause | block: refuse → audit() → emit()
 * Read-only tools that policy allows run directly and are audited, with no Action row.
 * Everything else becomes an Action with an idempotency key, so a retry or a resumed run never applies twice.
 * A handler's writes, its Action row, its audit entry and its event commit together or not at all.
 */

type ActionRow = typeof schema.actions.$inferSelect;

/** An error thrown inside a tool's handler (or its output check): always recorded as a failed action, never re-thrown. */
class HandlerError extends Error {
  constructor(readonly inner: unknown) {
    super(errorText(inner));
  }
}
type Deps = { registry: ToolRegistry<Tx>; policy: PolicyEngine; now?: () => Date };

const scopeOf = (ctx: Ctx) => ({ brandId: ctx.brandId, userId: ctx.principalId });

function isUniqueViolation(err: unknown) {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

function errorText(err: unknown) {
  return err instanceof z.ZodError ? `Output didn't match the tool's schema: ${z.prettifyError(err)}` : (err as Error)?.message ?? String(err);
}

export function createToolRunner({ registry, policy, now = () => new Date() }: Deps): ToolRunner {
  async function execute(tool: AppTool, input: unknown, ctx: Ctx, tx: Tx, actionId?: string) {
    try {
      const raw = await tool.handler(input, { ctx, db: tx, actionId });
      return tool.output.parse(raw);
    } catch (err) {
      throw new HandlerError(err);
    }
  }

  function base(ctx: Ctx) {
    return { brandId: ctx.brandId, principalId: ctx.principalId, actor: ctx.actor, runId: ctx.runId };
  }

  async function outcomeOf(tx: Tx, row: ActionRow): Promise<ToolOutcome> {
    const tool = registry.get(row.tool);
    switch (row.status) {
      case "executed":
        return { status: "done", actionId: row.id, output: row.result?.output, visibility: tool?.visibility ?? "brand" };
      case "pending_approval":
      case "approved": {
        const [a] = await tx.select().from(schema.approvals).where(eq(schema.approvals.actionId, row.id));
        return { status: "pending_approval", actionId: row.id, approvalId: a.id };
      }
      case "blocked":
        return { status: "blocked", actionId: row.id, rule: String(row.result?.rule ?? "policy"), reasons: row.reasons };
      case "rejected":
      case "expired":
        return { status: "failed", actionId: row.id, error: `Approval ${row.status}` };
      case "failed":
        return { status: "failed", actionId: row.id, error: row.error ?? "failed" };
    }
  }

  async function existingOutcome(ctx: Ctx, key: string) {
    return withBrand(scopeOf(ctx), async (tx) => {
      const [row] = await tx
        .select()
        .from(schema.actions)
        .where(and(eq(schema.actions.brandId, ctx.brandId), eq(schema.actions.idempotencyKey, key)));
      return row ? outcomeOf(tx, row) : null;
    });
  }

  async function recordFailure(ctx: Ctx, values: Omit<typeof schema.actions.$inferInsert, "status" | "error">, error: string) {
    return withBrand(scopeOf(ctx), async (tx) => {
      const [row] = await tx
        .insert(schema.actions)
        .values({ ...values, status: "failed", error })
        .onConflictDoUpdate({
          target: [schema.actions.brandId, schema.actions.idempotencyKey],
          set: { status: "failed", error },
        })
        .returning();
      await audit(tx, { ...base(ctx), event: "core.action.failed", actionId: row.id, refs: { tool: row.tool } });
      await emit(tx, { name: "core.action.failed", brandId: ctx.brandId, actor: ctx.actor, payload: { actionId: row.id, tool: row.tool } });
      return { status: "failed", actionId: row.id, error } satisfies ToolOutcome;
    });
  }

  async function runAction(tool: AppTool, input: Record<string, unknown>, ctx: Ctx, proposed: ProposedAction, decision: PolicyDecision) {
    const values = {
      brandId: ctx.brandId,
      runId: ctx.runId ?? null,
      principalId: ctx.principalId,
      actorKind: ctx.actor.kind,
      actorId: ctx.actor.id,
      surface: ctx.surface,
      tool: tool.name,
      actionClass: tool.actionClass,
      // A private tool's input is the caller's own data (their memory): the brand's action log keeps no copy.
      input: tool.private ? { private: true } : input,
      idempotencyKey: proposed.idempotencyKey,
      estCredits: String(proposed.estCredits),
      verdict: decision.verdict,
      reasons: decision.reasons,
    } as const;
    const refs = { tool: tool.name, actionClass: tool.actionClass, verdict: decision.verdict };

    try {
      return await withBrand(scopeOf(ctx), async (tx): Promise<ToolOutcome> => {
        if (decision.verdict === "block") {
          const [row] = await tx
            .insert(schema.actions)
            .values({ ...values, status: "blocked", result: { rule: decision.rule } })
            .returning();
          await audit(tx, { ...base(ctx), event: "core.action.blocked", actionId: row.id, refs: { ...refs, rule: decision.rule } });
          await emit(tx, { name: "core.action.blocked", brandId: ctx.brandId, actor: ctx.actor, payload: { actionId: row.id, tool: tool.name } });
          return { status: "blocked", actionId: row.id, rule: decision.rule, reasons: decision.reasons };
        }

        if (decision.verdict === "ask") {
          const [row] = await tx.insert(schema.actions).values({ ...values, status: "pending_approval" }).returning();
          const remindAt = new Date(now().getTime() + APPROVAL_REMIND_AFTER_HOURS * 3600_000);
          const [approval] = await tx.insert(schema.approvals).values({ brandId: ctx.brandId, actionId: row.id, remindAt }).returning();
          await audit(tx, { ...base(ctx), event: "core.action.proposed", actionId: row.id, refs: { ...refs, approvalId: approval.id } });
          await emit(tx, {
            name: "core.approval.requested",
            brandId: ctx.brandId,
            actor: ctx.actor,
            payload: { actionId: row.id, approvalId: approval.id, tool: tool.name },
          });
          return { status: "pending_approval", actionId: row.id, approvalId: approval.id };
        }

        const [row] = await tx.insert(schema.actions).values({ ...values, status: "approved" }).returning();
        const output = await execute(tool, input, ctx, tx, row.id);
        await tx
          .update(schema.actions)
          .set({ status: "executed", result: { output }, executedAt: now() })
          .where(eq(schema.actions.id, row.id));
        await charge(tx, ctx, Number(row.estCredits));
        await audit(tx, { ...base(ctx), event: "core.action.executed", actionId: row.id, refs });
        await emit(tx, { name: "core.action.executed", brandId: ctx.brandId, actor: ctx.actor, payload: { actionId: row.id, tool: tool.name } });
        return { status: "done", actionId: row.id, output, visibility: tool.visibility };
      });
    } catch (err) {
      // Same key raced in from another call: return what that call recorded.
      if (isUniqueViolation(err)) return (await existingOutcome(ctx, proposed.idempotencyKey))!;
      if (!(err instanceof HandlerError)) throw err;
      return recordFailure(ctx, values, err.message);
    }
  }

  /** Charges a tool's credits in the transaction it ran in (only tools with a cost; most are free). */
  async function charge(tx: Tx, ctx: Ctx, credits: number) {
    if (credits > 0) await recordUsage(tx, ctx.brandId, { kind: "tool", runId: ctx.runId, costUsd: credits / CREDITS_PER_USD, credits });
  }

  /** The run path without tracing; `onDecision` reports the policy verdict to the span. */
  async function runUntraced(
    name: string,
    rawInput: unknown,
    ctx: Ctx,
    idempotencyKey: string,
    onDecision: (verdict: Verdict, actionClass: string) => void,
  ): Promise<ToolOutcome> {
    const tool = registry.get(name);
    if (!tool) return { status: "denied", reason: "unknown_tool", message: `No tool named ${name}` };
    if (tool.surfaces && !tool.surfaces.includes(ctx.surface)) {
      return { status: "denied", reason: "surface", message: `${name} isn't available on ${ctx.surface}` };
    }
    if (tool.peopleOnly && ctx.actor.kind !== "person") {
      return { status: "denied", reason: "people_only", message: `${name} can only be used by a person, on its settings page` };
    }
    if (tool.roles && !tool.roles.includes(ctx.role)) {
      return { status: "denied", reason: "role", message: `Your role in this brand can't use ${name}` };
    }
    if (!visibleTo(tool, { surface: ctx.surface, scopes: ctx.scopes })) {
      return { status: "denied", reason: "scope", message: `${name} needs the ${tool.scope} permission` };
    }
    const parsed = tool.input.safeParse(rawInput);
    if (!parsed.success) return { status: "denied", reason: "invalid_input", message: z.prettifyError(parsed.error) };
    let input = parsed.data as Record<string, unknown>;
    if (tool.prepare) {
      try {
        input = await tool.prepare(input, ctx);
      } catch (err) {
        const status = (err as { status?: number }).status;
        if (status && status < 500) return { status: "denied", reason: "invalid_input", message: (err as Error).message };
        throw err;
      }
    }

    // Output guard: a write or draft never stores a secret (it would then show up in replies and exports).
    if (!tool.readOnly) {
      const secrets = findSecrets(JSON.stringify(input));
      if (secrets.length) {
        return {
          status: "denied",
          reason: "secret",
          message: `That looks like it contains a secret (${secrets.join(", ")}). Secrets can't be saved in brand data; leave it out.`,
        };
      }
    }

    const proposed: ProposedAction = {
      tool: tool.name,
      actionClass: tool.actionClass,
      input,
      estCredits: estimateCredits(tool, input),
      idempotencyKey,
    };

    if (!tool.readOnly) {
      const existing = await existingOutcome(ctx, idempotencyKey);
      if (existing) return existing;
    }

    const decision = await policy.evaluate(proposed, ctx);
    onDecision(decision.verdict, tool.actionClass);

    if (tool.readOnly && decision.verdict === "auto") {
      try {
        return await withBrand(scopeOf(ctx), async (tx): Promise<ToolOutcome> => {
          const output = await execute(tool, input, ctx, tx);
          await charge(tx, ctx, proposed.estCredits);
          await audit(tx, { ...base(ctx), event: "core.tool.called", refs: { tool: tool.name, actionClass: tool.actionClass } });
          await emit(tx, { name: "core.tool.called", brandId: ctx.brandId, actor: ctx.actor, payload: { tool: tool.name } });
          return { status: "done", output, visibility: tool.visibility };
        });
      } catch (err) {
        if (!(err instanceof HandlerError)) throw err;
        return { status: "failed", error: err.message };
      }
    }

    return runAction(tool, input, ctx, proposed, decision);
  }

  const spanAttrs = (ctx: Ctx, tool: string) => ({
    type: "tool" as const,
    brandId: ctx.brandId,
    principalId: ctx.principalId,
    runId: ctx.runId,
    conversationId: ctx.conversationId,
    surface: ctx.surface,
    tainted: ctx.tainted,
    tool,
  });

  return {
    run(name, rawInput, ctx, { idempotencyKey }) {
      return tracer.span(`tool ${name}`, spanAttrs(ctx, name), async (span) => {
        const out = await runUntraced(name, rawInput, ctx, idempotencyKey, (verdict, actionClass) => span.set({ verdict, actionClass }));
        span.set({ status: out.status });
        return out;
      });
    },

    batchKeyOf(name) {
      return registry.get(name)?.batch?.key;
    },

    async approvalGate(name, db, action) {
      const gate = registry.get(name)?.approvalGate;
      return gate ? gate(db as Tx, action) : {};
    },

    executeApproved(actionId, ctx) {
      return tracer.span("tool (approved)", spanAttrs(ctx, "approved action"), async (span) => {
        const out = await executeApprovedUntraced(actionId, ctx);
        span.set({ status: out.status, verdict: "ask" });
        return out;
      });
    },
  };

  async function executeApprovedUntraced(actionId: string, ctx: Ctx): Promise<ToolOutcome> {
    try {
      return await withBrand(scopeOf(ctx), async (tx): Promise<ToolOutcome> => {
        // Lock the row: a second, concurrent call waits here and then sees "executed".
        const [row] = await tx.select().from(schema.actions).where(eq(schema.actions.id, actionId)).for("update");
        if (!row) throw new NotFoundError("Action not found");
        if (row.status !== "approved") {
          if (row.status === "executed") return outcomeOf(tx, row);
          throw new InvalidStateError(`Action is ${row.status}, not approved`);
        }
        const tool = registry.get(row.tool);
        if (!tool) throw new InvalidStateError(`Tool ${row.tool} no longer exists`);
        const output = await execute(tool, row.approvedInput ?? row.input, ctx, tx, row.id);
        await tx
          .update(schema.actions)
          .set({ status: "executed", result: { output }, executedAt: now() })
          .where(eq(schema.actions.id, row.id));
        await charge(tx, ctx, Number(row.estCredits));
        await audit(tx, { ...base(ctx), event: "core.action.executed", actionId: row.id, refs: { tool: row.tool, approved: true } });
        await emit(tx, { name: "core.action.executed", brandId: ctx.brandId, actor: ctx.actor, payload: { actionId: row.id, tool: row.tool } });
        return { status: "done", actionId: row.id, output, visibility: tool.visibility };
      });
    } catch (err) {
      if (!(err instanceof HandlerError)) throw err;
      const error = err.message;
      await withBrand(scopeOf(ctx), async (tx) => {
        await tx
          .update(schema.actions)
          .set({ status: "failed", error })
          .where(and(eq(schema.actions.id, actionId), eq(schema.actions.status, "approved")));
        await audit(tx, { ...base(ctx), event: "core.action.failed", actionId, refs: { approved: true } });
        await emit(tx, { name: "core.action.failed", brandId: ctx.brandId, actor: ctx.actor, payload: { actionId } });
      });
      return { status: "failed", actionId, error };
    }
  }
}
