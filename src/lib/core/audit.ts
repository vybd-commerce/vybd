import "server-only";
import { schema, type Tx } from "@/db";
import type { ActorKind } from "@/lib/contracts";

export type AuditInput = {
  brandId: string;
  principalId: string | null;
  actor: { kind: ActorKind; id: string };
  /** module.entity.verb, e.g. identity.brand.created */
  event: string;
  runId?: string | null;
  actionId?: string | null;
  /** References, not content. */
  refs?: Record<string, unknown>;
};

/** Append one audit event inside the caller's brand transaction. P0-6 routes every tool call through here. */
export async function audit(tx: Tx, e: AuditInput) {
  await tx.insert(schema.auditEvents).values({
    brandId: e.brandId,
    principalId: e.principalId,
    actorKind: e.actor.kind,
    actorId: e.actor.id,
    event: e.event,
    runId: e.runId ?? null,
    actionId: e.actionId ?? null,
    refs: e.refs ?? {},
  });
}
