import "server-only";
import { and, eq } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import type { ApprovalItem, Ctx, MemberRole } from "@/lib/contracts";
import { withBrand } from "@/lib/core";
import { manageableRoles, openInvites, teamMembers } from "@/lib/identity";
import type { SettingCard } from "./settings";

/** The Team page. Everyone on the team sees who is on it; the owner and admins also see and manage invites. */

export const ROLE_NAMES: Record<MemberRole, string> = { owner: "Owner", admin: "Admin", member: "Member" };
export const ROLE_ABOUT: Record<MemberRole, string> = {
  owner: "Changes the brand brain and decides every request.",
  admin: "Sees restricted items and Activity, and invites members.",
  member: "Works in the brand; changes go to the owner.",
};

export async function teamView(ctx: Ctx) {
  return withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, async (tx) => {
    const manage = manageableRoles(ctx.role);
    const members = await teamMembers(tx, ctx.brandId);
    return {
      me: ctx.principalId,
      myRole: ctx.role,
      /** Roles this viewer may invite (empty: they can't invite). */
      canInvite: manage,
      /** The owner's changes apply at once; an admin's go to the owner. */
      asks: ctx.role !== "owner",
      canChangeRoles: ctx.role === "owner",
      members: members.map((m) => ({
        ...m,
        canRemove: m.userId !== ctx.principalId && m.role !== "owner" && manage.includes(m.role as "admin" | "member"),
      })),
      invites: manage.length ? await openInvites(tx, ctx.brandId) : [],
    };
  });
}

/** The approvals card for an admin's team request: who, and what changes. */
export async function teamCardOf(tx: Tx, ctx: Ctx, i: Pick<ApprovalItem, "tool" | "input">): Promise<SettingCard | null> {
  const input = i.input as { email?: string; role?: MemberRole; userId?: string; inviteId?: string };
  const who = async (userId: string) => {
    const [m] = await tx
      .select({ name: schema.users.name, email: schema.users.email, role: schema.members.role })
      .from(schema.members)
      .innerJoin(schema.users, eq(schema.users.id, schema.members.userId))
      .where(and(eq(schema.members.brandId, ctx.brandId), eq(schema.members.userId, userId)));
    return m ? { name: m.name || m.email || "Someone", role: m.role } : null;
  };
  switch (i.tool) {
    case "invite_member":
      return { kind: "setting", name: input.email ?? "someone", changes: [{ label: "Joins as", from: null, to: ROLE_NAMES[input.role ?? "member"] }], lessProtection: null };
    case "revoke_invite": {
      const [inv] = await tx.select({ email: schema.invites.email }).from(schema.invites).where(and(eq(schema.invites.brandId, ctx.brandId), eq(schema.invites.id, input.inviteId ?? "")));
      return { kind: "setting", name: `Cancel the invite to ${inv?.email ?? "someone"}`, changes: [{ label: "Invite", from: "Open", to: "Cancelled" }], lessProtection: null };
    }
    case "change_member_role": {
      const m = await who(input.userId ?? "");
      return { kind: "setting", name: m?.name ?? "Someone who left", changes: [{ label: "Role", from: m ? ROLE_NAMES[m.role] : null, to: ROLE_NAMES[input.role ?? "member"] }], lessProtection: null };
    }
    case "remove_member": {
      const m = await who(input.userId ?? "");
      return { kind: "setting", name: `Remove ${m?.name ?? "someone who already left"}`, changes: [{ label: "Role", from: m ? ROLE_NAMES[m.role] : null, to: "Off the team" }], lessProtection: null };
    }
    default:
      return null;
  }
}
