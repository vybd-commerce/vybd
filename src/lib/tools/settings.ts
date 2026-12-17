import "server-only";
import { z } from "zod";
import { ACTION_CLASSES, VERDICTS } from "@/lib/contracts";
import { appTool, ForbiddenError } from "@/lib/core";
import { roleCan } from "@/lib/identity";
import { setApprovalSetting } from "@/lib/policy";

/**
 * The owner's approval settings, from the Approvals settings page only: peopleOnly, so no agent or AI app is ever
 * offered it or can run it, and an instruction hidden in outside content can't loosen the brand's approvals.
 */
export const setApprovalSettingTool = appTool({
  name: "set_approval_setting",
  description: "Change what one kind of action does without asking: run on its own, ask the owner first, or never run, with its limit.",
  input: z.object({
    actionClass: z.enum(ACTION_CLASSES),
    mode: z.enum(VERDICTS),
    limit: z.number().int().min(0).max(100_000).nullable().optional(),
    baseVersion: z.number().int().min(0),
  }),
  output: z.object({ actionClass: z.string(), version: z.number(), changed: z.boolean() }),
  actionClass: "write_knowledge",
  scope: "brand:write",
  estCredits: 0,
  visibility: "brand",
  surfaces: ["web"],
  peopleOnly: true,
  handler: async (input, { ctx, db: tx }) => {
    if (!roleCan(ctx.role, "edit_policy")) throw new ForbiddenError("Only the owner changes the brand's approval settings.");
    return setApprovalSetting(tx, ctx, input);
  },
});
