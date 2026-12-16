import "server-only";
import { redirect } from "next/navigation";
import { auth } from "@/auth";

/** The signed-in person. P0-4 turns this into the full Ctx (brand, actor, visibility, run, taint). */
export type Principal = { userId: string; role: "user" | "operator" };

/** Current principal, or redirect to /login. */
export async function requirePrincipal(next?: string): Promise<Principal> {
  const session = await auth();
  if (!session?.user?.id) redirect(next ? `/login?next=${encodeURIComponent(next)}` : "/login");
  return { userId: session.user.id, role: session.user.role };
}

/** For route handlers: null instead of a redirect. */
export async function getPrincipal(): Promise<Principal | null> {
  const session = await auth();
  if (!session?.user?.id) return null;
  return { userId: session.user.id, role: session.user.role };
}
