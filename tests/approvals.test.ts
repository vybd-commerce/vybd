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
import { createApprovalService, remindOwners } from "@/lib/policy/approvals";
import type { Mail } from "@/lib/core/mail";
import { createPolicyEngine } from "@/lib/policy/engine";

/** P0-8 done-when: approve applies the action once. Only the owner decides; requests stay open, with a reminder. */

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
let adminId: string;
let owner: Ctx;
let member: Ctx;
let admin: Ctx;

const emails = new Map<string, string>();
async function newUser(tag: string) {
  const [u] = await db.insert(schema.users).values({ email: `${tag}-${randomUUID()}@test.dev` }).returning();
  emails.set(u.id, u.email!);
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
  adminId = await newUser("admin");
  brandId = (await createBrand(ownerId, { name: "Approvals Co" })).id;
  await inBrand(async (tx) => {
    await tx.insert(schema.members).values([
      { brandId, userId: memberId, role: "member" },
      { brandId, userId: adminId, role: "admin" },
    ]);
  });
  owner = ctxFor(ownerId, "owner");
  member = ctxFor(memberId, "member");
  admin = ctxFor(adminId, "admin");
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

  it("approving twice at once runs it once", async () => {
    const v = await version();
    const { approvalId } = await request();
    const [a, b] = await Promise.all([approvals.decide(approvalId, "approved", owner), approvals.decide(approvalId, "approved", owner)]);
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
    await expect(approvals.decide(approvalId, "approved", member)).rejects.toThrow(/Only the brand's owner/);
  });

  it("an admin can't either: only the owner decides", async () => {
    const { approvalId, actionId } = await request();
    await expect(approvals.decide(approvalId, "approved", admin)).rejects.toThrow(/Only the brand's owner/);
    await expect(approvals.decide(approvalId, "rejected", admin)).rejects.toThrow(/Only the brand's owner/);
    expect(await actionStatus(actionId)).toBe("pending_approval");
  });
});

describe("requests stay open, with a reminder", () => {
  const dueNow = (approvalId: string) =>
    inBrand((tx) => tx.update(schema.approvals).set({ remindAt: new Date(Date.now() - 1000) }).where(eq(schema.approvals.id, approvalId)));

  it("a new request is set to remind the owner after 72 hours", async () => {
    const { approvalId } = await request();
    const [a] = await inBrand((tx) => tx.select().from(schema.approvals).where(eq(schema.approvals.id, approvalId)));
    const hours = (a.remindAt.getTime() - a.createdAt.getTime()) / 3_600_000;
    expect(hours).toBeGreaterThan(71.9);
    expect(hours).toBeLessThan(72.1);
    expect(a.remindedAt).toBeNull();
  });

  it("the sweep emails the owner once per brand, audits it, and leaves the requests open", async () => {
    const one = await request();
    const two = await request();
    const fresh = await request();
    await dueNow(one.approvalId);
    await dueNow(two.approvalId);

    const sent: Mail[] = [];
    const send = async (m: Mail) => void sent.push(m);
    const reminded = (await remindOwners(new Date(), send)).filter((r) => r.brandId === brandId);
    expect(reminded).toEqual([{ brandId, ownerEmail: emails.get(ownerId), waiting: 2 }]);
    const mine = sent.filter((m) => m.to === emails.get(ownerId));
    expect(mine).toHaveLength(1);
    expect(mine[0].subject).toBe("Approvals Co: 2 requests are waiting for you");
    expect(mine[0].text).toContain(`/brands/${brandId}/approvals`);
    expect(sent.map((m) => m.to)).not.toContain(emails.get(adminId));

    for (const r of [one, two, fresh]) expect(await actionStatus(r.actionId)).toBe("pending_approval");
    const audits = await inBrand((tx) => tx.select().from(schema.auditEvents).where(eq(schema.auditEvents.actionId, one.actionId)));
    expect(audits.map((a) => [a.event, a.actorKind])).toContainEqual(["policy.approval.reminded", "system"]);

    // Once only: a second sweep sends nothing for these requests.
    const again: Mail[] = [];
    await remindOwners(new Date(), async (m) => void again.push(m));
    expect(again.filter((m) => m.to === emails.get(ownerId))).toHaveLength(0);

    // Still in the inbox, and the owner can still approve it.
    expect((await approvals.listPending(owner)).map((i) => i.approvalId)).toContain(one.approvalId);
    expect((await approvals.decide(one.approvalId, "approved", owner)).decision).toBe("approved");
  });
});

describe("inbox", () => {
  it("the owner sees every pending request; others see only their own, however old", async () => {
    const mine = await request(member);
    const owners = await request(owner);
    const ownerList = (await approvals.listPending(owner)).map((i) => i.approvalId);
    expect(ownerList).toEqual(expect.arrayContaining([mine.approvalId, owners.approvalId]));
    const memberList = (await approvals.listPending(member)).map((i) => i.approvalId);
    expect(memberList).toContain(mine.approvalId);
    expect(memberList).not.toContain(owners.approvalId);
    expect((await approvals.listPending(admin)).map((i) => i.approvalId)).not.toContain(mine.approvalId);

    const card = (await approvals.listPending(owner)).find((i) => i.approvalId === mine.approvalId)!;
    expect(card).toMatchObject({ tool: "update_brief", actionClass: "write_knowledge", requestedBy: memberId });
    expect(card.input).toMatchObject({ field: "tagline" });
    expect(card.reasons[0]).toMatch(/need approval by default/);

    await inBrand((tx) => tx.update(schema.approvals).set({ createdAt: new Date(Date.now() - 30 * 86_400_000) }).where(eq(schema.approvals.id, mine.approvalId)));
    expect((await approvals.listPending(owner)).map((i) => i.approvalId)).toContain(mine.approvalId);
  });
});
