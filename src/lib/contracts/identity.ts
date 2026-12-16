import type { Ctx, MemberRole, Visibility } from "./ctx";

/** M1: identity and tenancy. */

export interface Member {
  brandId: string;
  userId: string;
  role: MemberRole;
  jobTitle?: string | null;
  backupApproverId?: string | null;
}

export const PERMISSIONS = [
  "approve_action",
  "edit_policy",
  "edit_beliefs",
  "manage_members",
  "buy_job",
  "view_audit",
  "view_restricted",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** What a viewer needs to see an item. `ownerId` is the person a private item belongs to. */
export interface Visible {
  visibility: Visibility;
  ownerId?: string | null;
  /** For restricted items: roles allowed. Default: owner and admin. */
  roles?: readonly MemberRole[];
}

export interface IdentityService {
  getMember(ctx: Ctx, userId: string): Promise<Member | null>;
  can(ctx: Ctx, permission: Permission): boolean;
  /** Filter for every read path: an agent never sees more than its principal. */
  canSee(ctx: Ctx, item: Visible): boolean;
}
