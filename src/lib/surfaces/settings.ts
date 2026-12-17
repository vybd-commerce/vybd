import "server-only";
import type { Tx } from "@/db";
import type { ActionClass, ApprovalItem, Ctx, Verdict } from "@/lib/contracts";
import { withBrand } from "@/lib/core";
import { roleCan } from "@/lib/identity";
import { approvalSettings, CLASS_RULES, describeSettingChange, normalizeSetting } from "@/lib/policy";

/** The Approvals settings page and the card for a settings change. Everyone sees the settings; only the owner changes them. */

export async function approvalSettingsView(ctx: Ctx) {
  return withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, async (tx) => ({
    settings: await approvalSettings(tx, ctx.brandId),
    canEdit: roleCan(ctx.role, "edit_policy"),
  }));
}

export type SettingCard = { kind: "setting"; name: string; changes: { label: string; from: string | null; to: string | null }[]; lessProtection: string | null };

export async function settingCardOf(tx: Tx, ctx: Ctx, i: Pick<ApprovalItem, "tool" | "input">): Promise<SettingCard | null> {
  if (i.tool !== "set_approval_setting") return null;
  const input = i.input as { actionClass: ActionClass; mode: Verdict; limit?: number | null };
  const rule = CLASS_RULES[input.actionClass];
  const cur = (await approvalSettings(tx, ctx.brandId)).find((s) => s.actionClass === input.actionClass);
  if (!rule || !cur) return null;
  try {
    const n = normalizeSetting(input);
    const limit = rule.limit ? (n.limits[rule.limit.key] ?? rule.limit.default ?? null) : null;
    return { kind: "setting", name: rule.name, ...describeSettingChange(rule, { mode: cur.mode, limit: cur.limit }, { mode: n.mode, limit }) };
  } catch (err) {
    return { kind: "setting", name: rule.name, changes: [{ label: "Problem", from: null, to: (err as Error).message }], lessProtection: null };
  }
}
