import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { db, schema, sql } from "@/db";
import type { ApprovalService, Ctx, MemberRole } from "@/lib/contracts";
import { agentCtx, personCtx } from "@/lib/core/ctx";
import { createToolRunner } from "@/lib/core/runner";
import { withBrand } from "@/lib/core/tenant";
import { appTool, createRegistry } from "@/lib/core/tools";
import { createBrand } from "@/lib/identity/brands";
import { createApprovalService, expireDueApprovals } from "@/lib/policy/approvals";
import { createPolicyEngine } from "@/lib/policy/engine";

/** P0-8 done-when: approve applies the action once; expired approvals reject. */

const updateBrief = appTool({
  name: "update_brief",
  description: "Write a new brief version.",
  input: z.object({ field: z.string(), value: z.string() }),
  output: z.object({ version: z.number() }),
  actionClass: "write_knowledge",
  scope: "brand:write",
  estCredits: 0,
  visibility: "brand",
  handler: async ({ field, value }, { ctx, db: tx }) => {
    const [b] = await tx.select().from(schema.briefVersions).orderBy(desc(schema.briefVersions.version)).limit(1);
    await tx.insert(schema.briefVersions).values({
      brandId: ctx.brandId,
      version: b.version + 1,
      fields: { ...b.fields, [field]: value },
      source: "agent",
      authorId: ctx.principalId,
    });
    return { version: b.version + 1 };
  },
});

const runner = createToolRunner({ registry: createRegistry([updateBrief]), policy: createPolicyEngine() });
const approvals: ApprovalService = createApprovalService({ runner });

let brandId: string;
let ownerId: string;
let memberId: string;
let backupId: string;
let owner: Ctx;
let member: Ctx;
let backup: Ctx;

async function newUser(tag: string) {
  const [u] = await db.insert(schema.users).values({ email: `${tag}-${randomUUID()}@test.dev` }).returning();
  return u.id;
}
const inBrand = <T>(fn: Parameters<typeof withBrand<T>>[1]) => withBrand({ brandId, userId: ownerId }, fn);
const ctxFor = (userId: string, role: MemberRole) => personCtx({ brandId, userId, role, surface: "web" });
const version = async () =>
  (await inBrand((tx) => tx.select().from(schema.briefVersions).orderBy(desc(schema.briefVersions.version)).limit(1)))[0].version;

/** A member's agent asks for a brief edit; write_knowledge defaults to ask for agents. */
async function request(by: Ctx = member) {
  const out = await runner.run("update_brief", { field: "tagline", value: `v-${randomUUID()}` }, agentCtx(by, "agent"), { idempotencyKey: randomUUID() });
  if (out.status !== "pending_approval") throw new Error(`expected pending_approval, got ${out.status}`);
  return out;
}
const actionStatus = async (actionId: string) =>
  (await inBrand((tx) => tx.select().from(schema.actions).where(eq(schema.actions.id, actionId))))[0].status;

beforeAll(async () => {
  ownerId = await newUser("owner");
  memberId = await newUser("member");
  backupId = await newUser("backup");
  brandId = (await createBrand(ownerId, { name: "Approvals Co" })).id;
  await inBrand(async (tx) => {
    await tx.insert(schema.members).values([
      { brandId, userId: memberId, role: "member", backupApproverId: backupId },
      { brandId, userId: backupId, role: "member" },
    ]);
  });
  owner = ctxFor(ownerId, "owner");
  member = ctxFor(memberId, "member");
  backup = ctxFor(backupId, "member");
});

afterAll(async () => {
  await sql.end();
});

describe("approve", () => {
  it("runs the action once, for the person who asked, recording the approver", async () => {
    const v = await version();
    const { approvalId, actionId } = await request();
    const res = await approvals.decide(approvalId, "approved", owner, "Looks right");
    expect(res).toMatchObject({ decision: "approved", outcome: { status: "done", output: { version: v + 1 } } });
    expect(await version()).toBe(v + 1);
    expect(await actionStatus(actionId)).toBe("executed");

    const [approval] = await inBrand((tx) => tx.select().from(schema.approvals).where(eq(schema.approvals.id, approvalId)));
    expect(approval).toMatchObject({ decision: "approved", approverId: ownerId, note: "Looks right" });
    const [brief] = await inBrand((tx) => tx.select().from(schema.briefVersions).orderBy(desc(schema.briefVersions.version)).limit(1));
    expect(brief.authorId).toBe(memberId);
    const events = await inBrand((tx) => tx.select().from(schema.auditEvents).where(eq(schema.auditEvents.actionId, actionId)));
    expect(events.map((e) => [e.event, e.actorId])).toEqual([
      ["core.action.proposed", "agent"], // the member's agent proposed it; the member is the principal (brief.authorId)
      ["policy.approval.approved", ownerId],
      ["core.action.executed", ownerId],
    ]);
  });

  it("approving twice (or two approvers at once) runs it once", async () => {
    const v = await version();
    const { approvalId } = await request();
    const admin = await newUser("admin");
    await inBrand((tx) => tx.insert(schema.members).values({ brandId, userId: admin, role: "admin" }));
    const [a, b] = await Promise.all([
      approvals.decide(approvalId, "approved", owner),
      approvals.decide(approvalId, "approved", ctxFor(admin, "admin")),
    ]);
    expect(a.decision).toBe("approved");
    expect(b.decision).toBe("approved");
    expect(await version()).toBe(v + 1);
    expect(await approvals.decide(approvalId, "approved", owner)).toMatchObject({ outcome: { status: "done", output: { version: v + 1 } } });
    expect(await version()).toBe(v + 1);
  });
});

describe("reject", () => {
  it("changes nothing, and the decision can't be flipped later", async () => {
    const v = await version();
    const { approvalId, actionId } = await request();
    expect(await approvals.decide(approvalId, "rejected", owner, "Not this tagline")).toEqual({ decision: "rejected" });
    expect(await actionStatus(actionId)).toBe("rejected");
    expect(await version()).toBe(v);
    await expect(approvals.decide(approvalId, "approved", owner)).rejects.toThrow(/already rejected/);
    await expect(runner.executeApproved(actionId, owner)).rejects.toThrow(/rejected, not approved/);
  });
});

describe("who can decide", () => {
  it("a plain member can't approve, even their own request", async () => {
    const { approvalId } = await request();
    await expect(approvals.decide(approvalId, "approved", member)).rejects.toThrow(/owner, an admin or the backup approver/);
  });

  it("the backup approver named on the request can", async () => {
    const { approvalId } = await request();
    expect((await approvals.decide(approvalId, "approved", backup)).decision).toBe("approved");
    const [e] = await inBrand((tx) =>
      tx.select().from(schema.auditEvents).where(eq(schema.auditEvents.event, "policy.approval.approved")).orderBy(desc(schema.auditEvents.id)).limit(1),
    );
    expect(e.refs).toMatchObject({ asBackup: true });
  });

  it("a backup for someone else's requests can't", async () => {
    const { approvalId } = await request(owner);
    await expect(approvals.decide(approvalId, "approved", backup)).rejects.toThrow(/backup approver/);
  });
});

describe("expiry", () => {
  const expireNow = (approvalId: string) =>
    inBrand((tx) => tx.update(schema.approvals).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.approvals.id, approvalId)));

  it("an expired approval can't be approved, and its action is marked expired", async () => {
    const v = await version();
    const { approvalId, actionId } = await request();
    await expireNow(approvalId);
    await expect(approvals.decide(approvalId, "approved", owner)).rejects.toThrow(/expired/);
    expect(await actionStatus(actionId)).toBe("expired");
    expect(await version()).toBe(v);
    await expect(approvals.decide(approvalId, "approved", owner)).rejects.toThrow(/already expired/);
  });

  it("the sweep expires overdue approvals in every brand, once, and audits it", async () => {
    const { approvalId, actionId } = await request();
    const fresh = await request();
    await expireNow(approvalId);
    const swept = await expireDueApprovals();
    expect(swept.map((s) => s.approvalId)).toContain(approvalId);
    expect(swept.map((s) => s.approvalId)).not.toContain(fresh.approvalId);
    expect(await actionStatus(actionId)).toBe("expired");
    expect(await actionStatus(fresh.actionId)).toBe("pending_approval");
    const audits = await inBrand((tx) => tx.select().from(schema.auditEvents).where(eq(schema.auditEvents.actionId, actionId)));
    expect(audits.map((a) => [a.event, a.actorKind])).toContainEqual(["policy.approval.expired", "system"]);
    expect((await expireDueApprovals()).map((s) => s.approvalId)).not.toContain(approvalId);
  });
});

describe("inbox", () => {
  it("owners see every pending approval; members see their own and those they back up; expired ones drop out", async () => {
    const mine = await request(member);
    const owners = await request(owner);
    const ownerList = (await approvals.listPending(owner)).map((i) => i.approvalId);
    expect(ownerList).toEqual(expect.arrayContaining([mine.approvalId, owners.approvalId]));
    const memberList = (await approvals.listPending(member)).map((i) => i.approvalId);
    expect(memberList).toContain(mine.approvalId);
    expect(memberList).not.toContain(owners.approvalId);
    expect((await approvals.listPending(backup)).map((i) => i.approvalId)).toContain(mine.approvalId);

    const card = (await approvals.listPending(owner)).find((i) => i.approvalId === mine.approvalId)!;
    expect(card).toMatchObject({ tool: "update_brief", actionClass: "write_knowledge", requestedBy: memberId, backupApproverId: backupId });
    expect(card.input).toMatchObject({ field: "tagline" });
    expect(card.reasons[0]).toMatch(/need approval by default/);

    await inBrand((tx) => tx.update(schema.approvals).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.approvals.id, mine.approvalId)));
    expect((await approvals.listPending(owner)).map((i) => i.approvalId)).not.toContain(mine.approvalId);
  });
});
