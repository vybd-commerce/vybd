"use server";

import { signIn, signOut } from "@/auth";
import { sanitizeNext } from "@/app/login/safe-next";

export async function signInWithEmail(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim();
  await signIn("email", { email, redirectTo: sanitizeNext(formData.get("next")) });
}

export async function signInWithGoogle(formData: FormData) {
  await signIn("google", { redirectTo: sanitizeNext(formData.get("next")) });
}

export async function signInWithGitHub(formData: FormData) {
  await signIn("github", { redirectTo: sanitizeNext(formData.get("next")) });
}

export async function signOutAction() {
  await signOut({ redirectTo: "/login" });
}
