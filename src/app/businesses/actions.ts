"use server";

import { refresh } from "next/cache";
import { ForbiddenError } from "@/lib/core";
import { updateBusiness } from "@/lib/identity";
import { requirePrincipal } from "@/lib/session";

export type BusinessFormState = { error: string | null; notice: string | null };

/** Renames a business or links it to its brain space. Owners and admins only. */
export async function saveBusiness(_: BusinessFormState, form: FormData): Promise<BusinessFormState> {
  const businessId = String(form.get("businessId") ?? "");
  const { userId } = await requirePrincipal(`/businesses/${businessId}`);
  const name = String(form.get("name") ?? "").trim();
  if (!name) return { error: "Give the business a name.", notice: null };
  if (name.length > 100) return { error: "Keep the name under 100 characters.", notice: null };
  try {
    await updateBusiness(userId, businessId, { name, brainSpaceId: String(form.get("brainSpaceId") ?? "") });
  } catch (err) {
    if (err instanceof ForbiddenError) return { error: "Only the business's owner or an admin can change it.", notice: null };
    if ((err as { code?: string; cause?: { code?: string } }).cause?.code === "23505")
      return { error: "Another business is already linked to that brain space.", notice: null };
    if (err instanceof Error && /brain space id|needs a name/.test(err.message)) return { error: err.message, notice: null };
    throw err;
  }
  refresh();
  return { error: null, notice: "Saved." };
}
