"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { signIn, signOut } from "@/auth";
import { sanitizeNext } from "@/app/login/safe-next";
import { INVITE_COOKIE, approveWaitlist, inviteTokenIn, revokeConnectedAgent } from "@/lib/identity";
import { requirePrincipal } from "@/lib/session";

/** Where to go after sign-in. Coming from an invite link, remember it: an invited person passes the beta gate. */
async function nextFrom(formData: FormData) {
  const next = sanitizeNext(formData.get("next"));
  const token = inviteTokenIn(next);
  if (token) (await cookies()).set(INVITE_COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", maxAge: 60 * 60 * 24, path: "/" });
  return next;
}

export async function signInWithEmail(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim();
  await signIn("email", { email, redirectTo: await nextFrom(formData) });
}

export async function signInWithGoogle(formData: FormData) {
  await signIn("google", { redirectTo: await nextFrom(formData) });
}

export async function signInWithGitHub(formData: FormData) {
  await signIn("github", { redirectTo: await nextFrom(formData) });
}

/** From the waitlist: open a pasted invite. Only the token is used, so a link to another site leads nowhere. */
export async function openInviteAction(formData: FormData) {
  const pasted = String(formData.get("invite") ?? "").trim();
  const token = pasted.match(/(?:^|\/invite\/)([\w-]{20,100})(?:[?#].*)?$/)?.[1];
  redirect(token ? `/invite/${token}` : "/login?waitlist=1&invite=invalid");
}

/** Signs out, then to sign-in; with a `next` (an invite link, say), sign-in returns there. */
export async function signOutAction(formData?: FormData) {
  const next = formData?.get("next");
  await signOut({ redirectTo: next ? `/login?next=${encodeURIComponent(sanitizeNext(next))}` : "/login" });
}

/** Settings: cut off one connected AI app. Its tokens and any unused sign-in code stop working at once. */
export async function revokeConnectedAgentAction(clientId: string): Promise<string | null> {
  const { userId } = await requirePrincipal("/settings");
  const id = z.string().min(1).max(255).safeParse(clientId);
  if (!id.success) return "Invalid agent connection.";
  try {
    await revokeConnectedAgent(userId, id.data);
  } catch (error) {
    console.error("Failed to revoke agent connection", error);
    return "Could not revoke access. Try again.";
  }
  revalidatePath("/settings");
  return null;
}

/** Operators only (checked in approveWaitlist). */
export async function approveWaitlistAction(formData: FormData) {
  await approveWaitlist(await requirePrincipal("/ops/waitlist"), String(formData.get("email") ?? ""));
  revalidatePath("/ops/waitlist");
}
