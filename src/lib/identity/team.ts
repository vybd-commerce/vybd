import "server-only";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import type { Ctx, MemberRole } from "@/lib/contracts";
import { audit, ForbiddenError, InvalidStateError, NotFoundError, withUser } from "@/lib/core";

/**
 * M1's team: who is in a brand, invites by email, role changes and removals. The owner manages everyone; admins
 * invite and remove members (and their changes go to the owner first, like any change but the owner's). There is
 * one owner; handing ownership over is a later step.
 */

export const INVITE_DAYS = 7;
export const INVITE_ROLES = ["admin", "member"] as const;
export type InviteRole = (typeof INVITE_ROLES)[number];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const hashInviteToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Which roles this person may hand out or take away. */
export function manageableRoles(role: MemberRole): readonly InviteRole[] {
  return role === "owner" ? INVITE_ROLES : role === "admin" ? ["member"] : [];
}

export async function teamMembers(tx: Tx, brandId: string) {
  return tx
    .select({
      userId: schema.members.userId,
      role: schema.members.role,
      jobTitle: schema.members.jobTitle,
      joinedAt: schema.members.joinedAt,
      name: schema.users.name,
      email: schema.users.email,
    })
    .from(schema.members)
    .innerJoin(schema.users, eq(schema.users.id, schema.members.userId))
    .where(eq(schema.members.brandId, brandId))
    .orderBy(sql`case ${schema.members.role} when 'owner' then 0 when 'admin' then 1 else 2 end`, asc(schema.members.joinedAt));
}

/** Invites still waiting to be used. */
export async function openInvites(tx: Tx, brandId: string, at = new Date()) {
  return tx
    .select({
      id: schema.invites.id,
      email: schema.invites.email,
      role: schema.invites.role,
      expiresAt: schema.invites.expiresAt,
      createdAt: schema.invites.createdAt,
      invitedBy: sql<string | null>`(select coalesce(u.name, u.email) from users u where u.id = ${schema.invites.createdBy})`,
    })
    .from(schema.invites)
    .where(
      and(
        eq(schema.invites.brandId, brandId),
        eq(schema.invites.shared, false),
        isNull(schema.invites.revokedAt),
        isNull(schema.invites.acceptedAt),
        gt(schema.invites.expiresAt, at),
      ),
    )
    .orderBy(asc(schema.invites.createdAt));
}

async function memberOf(tx: Tx, brandId: string, userId: string) {
  const [m] = await tx
    .select({ role: schema.members.role, name: schema.users.name, email: schema.users.email })
    .from(schema.members)
    .innerJoin(schema.users, eq(schema.users.id, schema.members.userId))
    .where(and(eq(schema.members.brandId, brandId), eq(schema.members.userId, userId)));
  return m ?? null;
}

const personName = (m: { name: string | null; email: string | null }) => m.name || m.email || "Someone";

/**
 * Creates an invite and returns its one-time token (only its hash is stored; the token goes in the email). A
 * second invite to the same address replaces the first, so "invite again" is how to resend.
 */
export async function createInvite(tx: Tx, ctx: Ctx, input: { email: string; role: InviteRole }, at = new Date()) {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 254) throw new InvalidStateError("That doesn't look like an email address.");
  if (!manageableRoles(ctx.role).includes(input.role)) {
    throw new ForbiddenError(input.role === "admin" ? "Only the owner invites admins." : "Only the owner and admins invite people.");
  }
  const [already] = await tx
    .select({ id: schema.members.userId })
    .from(schema.members)
    .innerJoin(schema.users, eq(schema.users.id, schema.members.userId))
    .where(and(eq(schema.members.brandId, ctx.brandId), sql`lower(${schema.users.email}) = ${email}`));
  if (already) throw new InvalidStateError(`${email} is already on the team.`);

  const replaced = await tx
    .update(schema.invites)
    .set({ revokedAt: at })
    .where(
      and(
        eq(schema.invites.brandId, ctx.brandId),
        eq(schema.invites.email, email),
        isNull(schema.invites.revokedAt),
        isNull(schema.invites.acceptedAt),
      ),
    )
    .returning({ id: schema.invites.id });

  const token = randomBytes(32).toString("base64url");
  const [invite] = await tx
    .insert(schema.invites)
    .values({
      tokenHash: hashInviteToken(token),
      brandId: ctx.brandId,
      email,
      role: input.role,
      createdBy: ctx.principalId,
      expiresAt: new Date(at.getTime() + INVITE_DAYS * 86_400_000),
    })
    .returning({ id: schema.invites.id, expiresAt: schema.invites.expiresAt });
  const [brand] = await tx.select({ name: schema.brands.name }).from(schema.brands).where(eq(schema.brands.id, ctx.brandId));
  const [inviter] = await tx.select({ name: schema.users.name, email: schema.users.email }).from(schema.users).where(eq(schema.users.id, ctx.principalId));
  return { inviteId: invite.id, email, role: input.role, expiresAt: invite.expiresAt, token, resent: replaced.length > 0, brandName: brand.name, invitedBy: inviter ? personName(inviter) : "Someone" };
}

/**
 * The shared link's token. It is derived from the invite's id and the server secret, so the team can see the link
 * again later while the database still holds only a hash. Changing AUTH_SECRET ends every shared link.
 */
export function sharedInviteToken(inviteId: string) {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not set");
  return createHmac("sha256", secret).update(`vybd:shared-invite:v1:${inviteId}`).digest("base64url");
}

/** The brand's live shared link, if it has one. */
export async function currentSharedInvite(tx: Tx, brandId: string, at = new Date()) {
  const [inv] = await tx
    .select({ id: schema.invites.id, tokenHash: schema.invites.tokenHash, expiresAt: schema.invites.expiresAt })
    .from(schema.invites)
    .where(and(eq(schema.invites.brandId, brandId), eq(schema.invites.shared, true), isNull(schema.invites.revokedAt), gt(schema.invites.expiresAt, at)));
  if (!inv) return null;
  const token = sharedInviteToken(inv.id);
  return hashInviteToken(token) === inv.tokenHash ? { inviteId: inv.id, token, expiresAt: inv.expiresAt } : null;
}

async function revokeSharedInvites(tx: Tx, brandId: string, at: Date) {
  await tx
    .update(schema.invites)
    .set({ revokedAt: at })
    .where(and(eq(schema.invites.brandId, brandId), eq(schema.invites.shared, true), isNull(schema.invites.revokedAt)));
}

/** One link the whole team can join from, as members, for INVITE_DAYS. Returns the live one unless asked to reset it. */
export async function createSharedInvite(tx: Tx, ctx: Ctx, input: { reset?: boolean } = {}, at = new Date()) {
  if (!manageableRoles(ctx.role).includes("member")) throw new ForbiddenError("Only the owner and admins invite people.");
  if (input.reset && ctx.role !== "owner") throw new ForbiddenError("Only the owner resets the invite link.");
  // One at a time per brand: two clicks at once give the same link.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`shared-invite:${ctx.brandId}`}))`);
  const live = input.reset ? null : await currentSharedInvite(tx, ctx.brandId, at);
  if (live) return { inviteId: live.inviteId, expiresAt: live.expiresAt, created: false };
  await revokeSharedInvites(tx, ctx.brandId, at);
  const id = randomUUID();
  const expiresAt = new Date(at.getTime() + INVITE_DAYS * 86_400_000);
  await tx.insert(schema.invites).values({
    id,
    tokenHash: hashInviteToken(sharedInviteToken(id)),
    brandId: ctx.brandId,
    shared: true,
    role: "member",
    createdBy: ctx.principalId,
    expiresAt,
  });
  return { inviteId: id, expiresAt, created: true };
}

export async function revokeInvite(tx: Tx, ctx: Ctx, inviteId: string, at = new Date()) {
  const [inv] = await tx.select().from(schema.invites).where(and(eq(schema.invites.brandId, ctx.brandId), eq(schema.invites.id, inviteId)));
  if (!inv) throw new NotFoundError("That invite doesn't exist.");
  if (!manageableRoles(ctx.role).includes(inv.role as InviteRole)) throw new ForbiddenError("Only the owner cancels an admin invite.");
  if (inv.acceptedAt) throw new InvalidStateError(`${inv.email} has already joined.`);
  if (!inv.revokedAt) await tx.update(schema.invites).set({ revokedAt: at }).where(eq(schema.invites.tokenHash, inv.tokenHash));
  return { inviteId, email: inv.email ?? "", revoked: true };
}

/** Owner only: make someone an admin or a member. The owner's own role doesn't change here. */
export async function changeRole(tx: Tx, ctx: Ctx, input: { userId: string; role: InviteRole }) {
  if (ctx.role !== "owner") throw new ForbiddenError("Only the owner changes roles.");
  if (input.userId === ctx.principalId) throw new InvalidStateError("You can't change your own role.");
  const m = await memberOf(tx, ctx.brandId, input.userId);
  if (!m) throw new NotFoundError("That person isn't on the team.");
  if (m.role === "owner") throw new InvalidStateError("The owner's role can't be changed.");
  if (m.role === input.role) return { userId: input.userId, name: personName(m), from: m.role, role: input.role, changed: false };
  await tx.update(schema.members).set({ role: input.role }).where(and(eq(schema.members.brandId, ctx.brandId), eq(schema.members.userId, input.userId)));
  return { userId: input.userId, name: personName(m), from: m.role, role: input.role, changed: true };
}

/**
 * Takes someone off the team. Their requests still waiting for the owner are closed as rejected (they could no
 * longer be run for them); what they added stays, and their private items stay theirs, out of everyone's view.
 */
export async function removeMember(tx: Tx, ctx: Ctx, userId: string, at = new Date()) {
  if (userId === ctx.principalId) throw new InvalidStateError("You can't remove yourself.");
  const m = await memberOf(tx, ctx.brandId, userId);
  if (!m) throw new NotFoundError("That person isn't on the team.");
  if (m.role === "owner") throw new InvalidStateError("The owner can't be removed.");
  if (!manageableRoles(ctx.role).includes(m.role as InviteRole)) throw new ForbiddenError("Only the owner removes an admin.");
  await tx.delete(schema.members).where(and(eq(schema.members.brandId, ctx.brandId), eq(schema.members.userId, userId)));
  // They may still have the shared link: end it, or it would let them straight back in.
  await revokeSharedInvites(tx, ctx.brandId, at);

  const closed = await tx
    .select({ approvalId: schema.approvals.id, actionId: schema.actions.id })
    .from(schema.approvals)
    .innerJoin(schema.actions, eq(schema.actions.id, schema.approvals.actionId))
    .where(and(eq(schema.approvals.brandId, ctx.brandId), eq(schema.approvals.decision, "pending"), eq(schema.actions.principalId, userId)));
  for (const c of closed) {
    await tx
      .update(schema.approvals)
      .set({ decision: "rejected", approverId: ctx.principalId, note: "They left the team", decidedAt: at })
      .where(eq(schema.approvals.id, c.approvalId));
    await tx.update(schema.actions).set({ status: "rejected" }).where(eq(schema.actions.id, c.actionId));
    await audit(tx, {
      brandId: ctx.brandId,
      principalId: userId,
      actor: ctx.actor,
      event: "policy.approval.rejected",
      actionId: c.actionId,
      refs: { approvalId: c.approvalId, reason: "left_team" },
    });
  }
  return { userId, name: personName(m), role: m.role, closedRequests: closed.length };
}

export type InviteStatus = "open" | "used" | "expired" | "revoked";

/** What an invite link is for, shown before joining. Null when the token is unknown. */
export async function lookupInvite(token: string) {
  const rows = await db.execute<{ brand_id: string; brand_name: string; role: MemberRole; email: string | null; invited_by: string | null; status: InviteStatus }>(
    sql`select * from invite_lookup(${hashInviteToken(token)})`,
  );
  const r = rows[0];
  return r ? { brandId: r.brand_id, brandName: r.brand_name, role: r.role, email: r.email, invitedBy: r.invited_by, status: r.status } : null;
}

export type AcceptResult = "joined" | "already_member" | "wrong_email" | "used" | "expired" | "revoked" | "invalid" | "signed_out";

/** Joins the brand as the signed-in person, if the invite is theirs and still open. Repeating it is harmless. */
export async function acceptInvite(token: string, userId: string): Promise<{ brandId: string | null; status: AcceptResult }> {
  return withUser(userId, async (tx) => {
    const rows = await tx.execute<{ brand_id: string | null; status: AcceptResult }>(sql`select * from accept_invite(${hashInviteToken(token)})`);
    return { brandId: rows[0]?.brand_id ?? null, status: rows[0]?.status ?? "invalid" };
  });
}
