import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, ToolOutcome } from "@/lib/contracts";
import { personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { approvals, runner } from "@/lib/system";
import { describe as describeActivity } from "@/components/workspace/format";

/**
 * M3's batch approvals: a request with several knowledge items is one card, and the owner may approve some items and
 * leave the rest out. The request is kept as it was asked; only the approved part runs, and the audit says what was left.
 */

let brandId: string;
let ownerId: string;
let owner: Ctx;
let member: Ctx;

const pending = (o: ToolOutcome) => {
  if (o.status !== "pending_approval") throw new Error(`expected pending_approval, got ${JSON.stringify(o)}`);
  return o;
};
const item = (title: string) => ({ title, text: `${title}: what we know.`, origin: "Founder call" });
const propose = async (titles: string[]) =>
  pending(await runner.run("add_knowledge", { items: titles.map(item), reason: "From the call" }, member, { idempotencyKey: randomUUID() }));
const titles = () =>
  withBrand({ brandId, userId: ownerId }, async (tx) => (await tx.select({ t: schema.knowledgeItems.title }).from(schema.knowledgeItems).where(eq(schema.knowledgeItems.brandId, brandId))).map((r) => r.t).sort());
const decisionOf = (approvalId: string) =>
  withBrand({ brandId, userId: ownerId }, async (tx) => (await tx.select({ d: schema.approvals.decision }).from(schema.approvals).where(eq(schema.approvals.id, approvalId)))[0].d);

beforeAll(async () => {
  const [u] = await db.insert(schema.users).values({ email: `ba-owner-${randomUUID()}@test.dev` }).returning();
  ownerId = u.id;
  brandId = (await createBrand(ownerId, { name: "Batch Co" })).id;
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  const [m] = await db.insert(schema.users).values({ email: `ba-member-${randomUUID()}@test.dev` }).returning();
  await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: m.id, role: "member" }));
  member = personCtx({ brandId, userId: m.id, role: "member", surface: "web" });
});

afterAll(async () => {
  await sql.end();
});

describe("approving a batch item by item", () => {
  it("runs only the items approved, in order, and keeps the request as asked", async () => {
    const asked = await propose(["Alpha note", "Bravo note", "Charlie note"]);
    const result = await approvals.decide(asked.approvalId, "approved", owner, undefined, { only: [2, 0] });
    expect(result).toMatchObject({ decision: "approved", outcome: { status: "done", output: { added: [{ title: "Alpha note" }, { title: "Charlie note" }] } } });
    expect(await titles()).toEqual(["Alpha note", "Charlie note"]);

    const [action] = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.actions).where(eq(schema.actions.id, asked.actionId)));
    expect((action.input.items as unknown[]).length).toBe(3);
    expect((action.approvedInput?.items as { title: string }[]).map((i) => i.title)).toEqual(["Alpha note", "Charlie note"]);

    const [ev] = await withBrand({ brandId, userId: ownerId }, (tx) =>
      tx
        .select()
        .from(schema.auditEvents)
        .where(and(eq(schema.auditEvents.actionId, asked.actionId), eq(schema.auditEvents.event, "policy.approval.approved"))),
    );
    expect(ev.refs).toMatchObject({ approvedItems: [0, 2], leftOutItems: [1], of: 3 });
    const line = describeActivity({ event: ev.event, tool: "add_knowledge", refs: ev.refs as Record<string, unknown> } as Parameters<typeof describeActivity>[0]);
    expect(line).toBe("approved 2 of 3 items in a knowledge addition, leaving out the rest");
  });

  it("all of them is the whole request", async () => {
    const asked = await propose(["Delta note", "Echo note"]);
    await approvals.decide(asked.approvalId, "approved", owner, undefined, { only: [0, 1] });
    const [action] = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.actions).where(eq(schema.actions.id, asked.actionId)));
    expect(action.approvedInput).toBeNull();
    expect(await titles()).toEqual(expect.arrayContaining(["Delta note", "Echo note"]));
  });

  it("refuses an empty or impossible choice, and leaves the request open", async () => {
    const asked = await propose(["Foxtrot note", "Golf note"]);
    await expect(approvals.decide(asked.approvalId, "approved", owner, undefined, { only: [] })).rejects.toThrow(/Pick at least one/);
    await expect(approvals.decide(asked.approvalId, "approved", owner, undefined, { only: [2] })).rejects.toThrow(/no item 3/);
    expect(await decisionOf(asked.approvalId)).toBe("pending");
    // Rejecting ignores any choice.
    expect(await approvals.decide(asked.approvalId, "rejected", owner, undefined, { only: [0] })).toEqual({ decision: "rejected" });
    expect(await titles()).not.toContain("Foxtrot note");
  });

  it("a request that isn't a batch can't be approved in part", async () => {
    const asked = pending(
      await runner.run("add_belief", { kind: "voice", text: "Calm and plain" }, member, { idempotencyKey: randomUUID() }),
    );
    await expect(approvals.decide(asked.approvalId, "approved", owner, undefined, { only: [0] })).rejects.toThrow(/can't be approved in part/);
    expect(await decisionOf(asked.approvalId)).toBe("pending");
  });

  it("only the owner decides, in part or whole", async () => {
    const asked = await propose(["Hotel note", "India note"]);
    await expect(approvals.decide(asked.approvalId, "approved", member, undefined, { only: [0] })).rejects.toThrow(/Only the brand's owner/);
  });
});
