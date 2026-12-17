import type { Ctx, MemberRole, Permission, Visible } from "@/lib/contracts";

/**
 * Which roles hold each permission. Only the owner changes the brand brain live and decides requests
 * (decided 2026-12-17); admins help run the team; members do the work.
 */
const GRANTS: Record<Permission, readonly MemberRole[]> = {
  approve_action: ["owner"],
  edit_policy: ["owner"],
  edit_beliefs: ["owner"],
  manage_members: ["owner", "admin"],
  buy_job: ["owner"],
  view_audit: ["owner", "admin"],
  view_restricted: ["owner", "admin"],
};

export function roleCan(role: MemberRole, permission: Permission) {
  return GRANTS[permission].includes(role);
}

/** M1's can(): what the principal may do. An agent acting for them gets no more. */
export function can(ctx: Pick<Ctx, "role">, permission: Permission) {
  return roleCan(ctx.role, permission);
}

/**
 * M1's canSee(): the filter on every read path. Private items are their owner's alone; restricted items need
 * one of the item's roles (default: owner and admin); brand and shareable items are open to every member.
 */
export function canSee(ctx: Pick<Ctx, "role" | "principalId">, item: Visible) {
  if (item.visibility === "private") return !!item.ownerId && item.ownerId === ctx.principalId;
  if (item.visibility === "restricted") return item.roles ? item.roles.includes(ctx.role) : roleCan(ctx.role, "view_restricted");
  return true;
}
