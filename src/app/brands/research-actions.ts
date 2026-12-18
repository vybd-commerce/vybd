"use server";

import { redirect } from "next/navigation";
import { ForbiddenError, InvalidStateError, NotFoundError } from "@/lib/core";
import { requirePrincipal } from "@/lib/session";
import { giveSecondLook, memberCtx } from "@/lib/surfaces";

export type ReviewFormState = { error: string | null; notice: string | null };

/** A teammate's second look at a research request: the flagged claims still ticked are kept, the rest struck. */
export async function reviewResearch(_: ReviewFormState, form: FormData): Promise<ReviewFormState> {
  const brandId = String(form.get("brandId") ?? "");
  const { userId } = await requirePrincipal(`/brands/${brandId}/competitors`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) return { error: "Brand not found.", notice: null };
  const keep = form.getAll("keep").map(Number).filter(Number.isInteger);
  let struck: number;
  try {
    struck = (await giveSecondLook(ctx, String(form.get("actionId") ?? ""), keep)).struck;
  } catch (err) {
    if (err instanceof InvalidStateError || err instanceof NotFoundError || err instanceof ForbiddenError) return { error: err.message, notice: null };
    throw err;
  }
  // The request leaves the page once looked at, so the confirmation is shown by the page itself.
  redirect(`/brands/${brandId}/competitors?looked=${struck}`);
}
