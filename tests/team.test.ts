import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, ToolOutcome } from "@/lib/contracts";
import type { Mail } from "@/lib/core/mail";
import { agentCtx, personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { canSignIn } from "@/lib/identity/beta";
import { acceptInvite, hashInviteToken, lookupInvite } from "@/lib/identity/team";
import { memberCtx } from "@/lib/surfaces/web";
import { teamView } from "@/lib/surfaces/team";
import { approvals, registry, runner } from "@/lib/system";

/** M1's team page: invite by email, join from the link, change roles, remove people. */

const sent: Mail[] = [];
vi.mock("@/lib/core/mail", () => ({ sendMail: async (m: Mail) => void sent.push(m) }));

let brandId: string;
let ownerId: string;
let owner: Ctx;
let admin: Ctx;
let member: Ctx;
const tag = randomUUID().slice(0, 8);

const run = (tool: string, input: unknown, ctx: Ctx) => runner.run(tool, input, ctx, { idempotencyKey: randomUUID() });
const done = <T = Record<string, unknown>>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};
const user = async (email: string) => (await db.insert(schema.users).values({ email }).returning())[0].id;
const tokenFor = (email: string) => {
  const mail = sent.findLast((m) => m.to === email);
  const token = mail?.text.match(/\/invite\/([\w-]+)/)?.[1];
  if (!token) throw new Error(`no invite mail for ${email}`);
  return token;
};
const roleOf = async (userId: string) =>
  (await withBrand({ brandId, userId: ownerId }, (tx) => tx.select({ role: schema.members.role }).from(schema.members).where(and(eq(schema.members.brandId, brandId), eq(schema.members.userId, userId)))))[0]?.role ?? null;

beforeAll(async () => {
  ownerId = await user(`t-owner-${tag}@test.dev`);
  brandId = (await createBrand(ownerId, { name: "Team Co" })).id;
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  const a = await user(`t-admin-${tag}@test.dev`);
  const m = await user(`t-member-${tag}@test.dev`);
  await withBrand({ brandId, userId: ownerId }, (tx) =>
    tx.insert(schema.members).values([
      { brandId, userId: a, role: "admin" },
      { brandId, userId: m, role: "member" },
    ]),
  );
  admin = personCtx({ brandId, userId: a, role: "admin", surface: "web" });
  member = personCtx({ brandId, userId: m, role: "member", surface: "web" });
});

afterAll(async () => {
  await sql.end();
});

describe("inviting and joining", () => {
  it("the owner's invite is emailed at once, and only the invited address can join with it, once", async () => {
    const email = `t-new-${tag}@test.dev`;
    const out = done(await run("invite_member", { email: email.toUpperCase(), role: "member" }, owner));
    expect(out).toMatchObject({ email, role: "member", resent: false });
    const token = tokenFor(email);
    expect(sent.at(-1)!.subject).toBe(`t-owner-${tag}@test.dev invited you to Team Co`);
    expect(await lookupInvite(token)).toMatchObject({ brandName: "Team Co", email, role: "member", status: "open" });
    expect((await teamView(owner)).invites.map((i) => i.email)).toContain(email);
    // Only the hash is stored.
    const rows = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.invites).where(eq(schema.invites.email, email)));
    expect(rows[0].tokenHash).not.toBe(token);

    const stranger = await user(`t-stranger-${tag}@test.dev`);
    expect(await acceptInvite(token, stranger)).toEqual({ brandId, status: "wrong_email" });
    expect(await memberCtx(stranger, brandId)).toBeNull();

    const invited = await user(email);
    expect(await acceptInvite(token, invited)).toEqual({ brandId, status: "joined" });
    expect(await roleOf(invited)).toBe("member");
    expect(await acceptInvite(token, invited)).toEqual({ brandId, status: "joined" });
    expect(await lookupInvite(token)).toMatchObject({ status: "used" });
    expect((await teamView(owner)).invites.map((i) => i.email)).not.toContain(email);

    const [ev] = await withBrand({ brandId, userId: ownerId }, (tx) =>
      tx.select().from(schema.auditEvents).where(and(eq(schema.auditEvents.brandId, brandId), eq(schema.auditEvents.event, "identity.member.joined"))),
    );
    expect(ev).toMatchObject({ principalId: invited, actorKind: "person", refs: { role: "member", invitedBy: ownerId } });
  });

  it("inviting again replaces the first link; cancelled and expired links don't work", async () => {
    const email = `t-again-${tag}@test.dev`;
    done(await run("invite_member", { email, role: "admin" }, owner));
    const first = tokenFor(email);
    expect(done(await run("invite_member", { email, role: "admin" }, owner))).toMatchObject({ resent: true });
    const second = tokenFor(email);
    const invited = await user(email);
    expect(await acceptInvite(first, invited)).toMatchObject({ status: "revoked" });

    const [inv] = (await teamView(owner)).invites.filter((i) => i.email === email);
    expect(done(await run("revoke_invite", { inviteId: inv.id }, owner))).toMatchObject({ email, revoked: true });
    expect(await acceptInvite(second, invited)).toMatchObject({ status: "revoked" });

    done(await run("invite_member", { email, role: "member" }, owner));
    const third = tokenFor(email);
    await withBrand({ brandId, userId: ownerId }, (tx) =>
      tx.update(schema.invites).set({ expiresAt: new Date(Date.now() - 1000) }).where(and(eq(schema.invites.email, email), eq(schema.invites.role, "member"))),
    );
    expect(await acceptInvite(third, invited)).toMatchObject({ status: "expired" });
    expect(await roleOf(invited)).toBeNull();
    expect(await acceptInvite("not-a-real-token-at-all-xxxx", invited)).toEqual({ brandId: null, status: "invalid" });
  });

  it("refuses bad addresses and people already on the team", async () => {
    expect(await run("invite_member", { email: "not an email", role: "member" }, owner)).toMatchObject({ status: "failed", error: /doesn't look like an email/ });
    expect(await run("invite_member", { email: `t-member-${tag}@test.dev`, role: "member" }, owner)).toMatchObject({ status: "failed", error: /already on the team/ });
  });

  it("members can't invite; admins invite members only, and the owner approves before the email goes", async () => {
    expect(await run("invite_member", { email: `t-x-${tag}@test.dev`, role: "member" }, member)).toMatchObject({ status: "denied", reason: "role" });
    const n = sent.length;
    const asked = await run("invite_member", { email: `t-byadmin-${tag}@test.dev`, role: "member" }, admin);
    expect(asked.status).toBe("pending_approval");
    expect(sent.length).toBe(n);
    if (asked.status !== "pending_approval") return;
    const result = await approvals.decide(asked.approvalId, "approved", owner);
    expect(result).toMatchObject({ decision: "approved", outcome: { status: "done" } });
    expect(sent.at(-1)!.to).toBe(`t-byadmin-${tag}@test.dev`);
    const [inv] = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.invites).where(eq(schema.invites.email, `t-byadmin-${tag}@test.dev`)));
    expect(inv.createdBy).toBe(admin.principalId);

    const adminForAdmin = await run("invite_member", { email: `t-boss-${tag}@test.dev`, role: "admin" }, admin);
    if (adminForAdmin.status !== "pending_approval") throw new Error("expected a request");
    expect(await approvals.decide(adminForAdmin.approvalId, "approved", owner)).toMatchObject({ outcome: { status: "failed", error: /Only the owner invites admins/ } });
  });

  it("no agent or AI app can invite, and the tools aren't offered to them", async () => {
    expect(await run("invite_member", { email: `t-agent-${tag}@test.dev`, role: "member" }, agentCtx(owner, "a"))).toMatchObject({ status: "denied", reason: "people_only" });
    const forAgents = registry.list({ surface: "web", forAgent: true }).map((t) => t.name);
    const mcp = registry.list({ surface: "mcp", scopes: ["brand:read", "brand:write"] }).map((t) => t.name);
    for (const t of ["invite_member", "revoke_invite", "change_member_role", "remove_member"]) {
      expect(forAgents).not.toContain(t);
      expect(mcp).not.toContain(t);
    }
  });
});

describe("roles and removal", () => {
  it("only the owner changes roles, never their own or the owner's", async () => {
    const p = await user(`t-promote-${tag}@test.dev`);
    await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: p, role: "member" }));
    expect(done(await run("change_member_role", { userId: p, role: "admin" }, owner))).toMatchObject({ from: "member", role: "admin", changed: true });
    expect(await roleOf(p)).toBe("admin");
    expect(await run("change_member_role", { userId: p, role: "member" }, admin)).toMatchObject({ status: "denied", reason: "role" });
    expect(await run("change_member_role", { userId: ownerId, role: "member" }, owner)).toMatchObject({ status: "failed", error: /your own role/ });
  });

  it("removing someone ends their access and closes their waiting requests; what they added stays", async () => {
    const leaver = await user(`t-leaver-${tag}@test.dev`);
    await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: leaver, role: "member" }));
    const leaverCtx = personCtx({ brandId, userId: leaver, role: "member", surface: "web" });
    const asked = await run("add_knowledge", { items: [{ title: "Leaver note", text: "Something they knew." }] }, leaverCtx);
    if (asked.status !== "pending_approval") throw new Error("expected a request");

    expect(done(await run("remove_member", { userId: leaver }, owner))).toMatchObject({ role: "member", closedRequests: 1 });
    expect(await memberCtx(leaver, brandId)).toBeNull();
    const [a] = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.approvals).where(eq(schema.approvals.id, asked.approvalId)));
    expect(a).toMatchObject({ decision: "rejected", note: "They left the team" });
  });

  it("nobody removes the owner or themselves; admins remove members only, through the owner", async () => {
    expect(await run("remove_member", { userId: ownerId }, owner)).toMatchObject({ status: "failed", error: /can't remove yourself/ });
    expect(await run("remove_member", { userId: member.principalId }, member)).toMatchObject({ status: "denied", reason: "role" });
    const asked = await run("remove_member", { userId: member.principalId }, admin);
    expect(asked.status).toBe("pending_approval");
    const view = await teamView(admin);
    expect(view.members.find((m) => m.role === "owner")?.canRemove).toBe(false);
    expect(view.members.find((m) => m.userId === member.principalId)?.canRemove).toBe(true);
    expect(view.canInvite).toEqual(["member"]);
    expect((await teamView(member)).canInvite).toEqual([]);
  });
});

describe("the shared link", () => {
  const link = async () => (await teamView(owner)).sharedLink?.url.split("/invite/")[1] ?? null;

  it("lets several people in as members, passes the beta gate, and is never stored or logged", async () => {
    expect(done(await run("create_invite_link", {}, owner))).toMatchObject({ created: true });
    const token = (await link())!;
    expect(done(await run("create_invite_link", {}, owner))).toMatchObject({ created: false });
    expect(await link()).toBe(token);
    expect(await lookupInvite(token)).toMatchObject({ brandName: "Team Co", email: null, role: "member", status: "open" });
    expect(await canSignIn(`t-anyone-${tag}@test.dev`, token)).toBe(true);
    for (const n of [1, 2]) {
      const id = await user(`t-shared${n}-${tag}@test.dev`);
      expect(await acceptInvite(token, id)).toEqual({ brandId, status: "joined" });
      expect(await acceptInvite(token, id)).toEqual({ brandId, status: "already_member" });
      expect(await roleOf(id)).toBe("member");
    }
    const actions = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.actions).where(eq(schema.actions.tool, "create_invite_link")));
    expect(JSON.stringify(actions)).not.toContain(token);
    expect((await teamView(owner)).invites.every((i) => i.email)).toBe(true);
  });

  it("stops working when the owner resets it, when it expires, and when someone is removed", async () => {
    const old = (await link())!;
    done(await run("create_invite_link", { reset: true }, owner));
    const fresh = (await link())!;
    expect(fresh).not.toBe(old);
    const late = await user(`t-late-${tag}@test.dev`);
    expect((await acceptInvite(old, late)).status).not.toBe("joined");
    expect(await canSignIn(`t-late2-${tag}@test.dev`, old)).toBe(false);

    expect(await acceptInvite(fresh, late)).toEqual({ brandId, status: "joined" });
    done(await run("remove_member", { userId: late }, owner));
    expect(await link()).toBeNull();
    expect((await acceptInvite(fresh, late)).status).not.toBe("joined");
    expect(await roleOf(late)).toBeNull();

    done(await run("create_invite_link", {}, owner));
    const last = (await link())!;
    await withBrand({ brandId, userId: ownerId }, (tx) => tx.update(schema.invites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.invites.tokenHash, hashInviteToken(last))));
    expect(await lookupInvite(last)).toMatchObject({ status: "expired" });
    expect((await acceptInvite(last, late)).status).toBe("expired");
  });

  it("is only for the owner and admins; an admin's request waits, and a member can't ask or see it", async () => {
    expect((await run("create_invite_link", {}, admin)).status).toBe("pending_approval");
    expect((await run("create_invite_link", {}, member)).status).toBe("denied");
    expect((await teamView(member)).sharedLink).toBeNull();
  });
});
