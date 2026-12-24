import "server-only";
import { z } from "zod";
import { appTool, appUrl, sendMail } from "@/lib/core";
import { changeRole, createInvite, createSharedInvite, INVITE_DAYS, INVITE_ROLES, removeMember, revokeInvite } from "@/lib/identity";

/**
 * The Team page's tools. People only (no agent or AI app may add someone to a brand) and only the owner and admins
 * may call them: the owner's changes apply at once; an admin's go to the owner first, like any other change.
 */
const team = {
  actionClass: "write_knowledge",
  scope: "brand:write",
  estCredits: 0,
  visibility: "brand",
  surfaces: ["web"],
  peopleOnly: true,
  roles: ["owner", "admin"],
} as const;

const ROLE_WORDS = { admin: "an admin", member: "a member" } as const;

export const inviteMemberTool = appTool({
  ...team,
  name: "invite_member",
  description: "Invite someone to the brand by email, as an admin or a member. Inviting the same address again sends a fresh link.",
  input: z.object({ email: z.string().trim().min(3).max(254), role: z.enum(INVITE_ROLES) }),
  output: z.object({ inviteId: z.string(), email: z.string(), role: z.enum(INVITE_ROLES), resent: z.boolean() }),
  handler: async (input, { ctx, db: tx }) => {
    const inv = await createInvite(tx, ctx, input);
    await sendMail({
      to: inv.email,
      subject: `${inv.invitedBy} invited you to ${inv.brandName}`,
      text: [
        `${inv.invitedBy} invited you to join ${inv.brandName} as ${ROLE_WORDS[inv.role]}.`,
        "",
        `Join here: ${appUrl()}/invite/${inv.token}`,
        "",
        `The link works for ${INVITE_DAYS} days, once, and only when you sign in as ${inv.email}.`,
      ].join("\n"),
    });
    return { inviteId: inv.inviteId, email: inv.email, role: inv.role, resent: inv.resent };
  },
});

export const createInviteLinkTool = appTool({
  ...team,
  name: "create_invite_link",
  description: "Get the brand's shared invite link, which anyone holding it can use to join as a member. With reset, the old link stops working and a new one replaces it.",
  input: z.object({ reset: z.boolean().optional() }),
  // Never the link itself: outputs are stored with the action, and only a hash of an invite's token may be.
  output: z.object({ inviteId: z.string(), expiresAt: z.string(), created: z.boolean() }),
  handler: async (input, { ctx, db: tx }) => {
    const inv = await createSharedInvite(tx, ctx, input);
    return { ...inv, expiresAt: inv.expiresAt.toISOString() };
  },
});

export const revokeInviteTool = appTool({
  ...team,
  name: "revoke_invite",
  description: "Cancel an invite that hasn't been used yet; its link stops working.",
  input: z.object({ inviteId: z.uuid() }),
  output: z.object({ inviteId: z.string(), email: z.string(), revoked: z.boolean() }),
  handler: (input, { ctx, db: tx }) => revokeInvite(tx, ctx, input.inviteId),
});

export const changeMemberRoleTool = appTool({
  ...team,
  roles: ["owner"],
  name: "change_member_role",
  description: "Make a team member an admin or a member.",
  input: z.object({ userId: z.string().min(1), role: z.enum(INVITE_ROLES) }),
  output: z.object({ userId: z.string(), name: z.string(), from: z.string(), role: z.string(), changed: z.boolean() }),
  handler: (input, { ctx, db: tx }) => changeRole(tx, ctx, input),
});

export const removeMemberTool = appTool({
  ...team,
  name: "remove_member",
  description: "Take someone off the team. Their requests still waiting for approval are closed.",
  input: z.object({ userId: z.string().min(1) }),
  output: z.object({ userId: z.string(), name: z.string(), role: z.string(), closedRequests: z.number() }),
  handler: (input, { ctx, db: tx }) => removeMember(tx, ctx, input.userId),
});

export const TEAM_TOOLS = [inviteMemberTool, createInviteLinkTool, revokeInviteTool, changeMemberRoleTool, removeMemberTool];
