import "server-only";
import { desc, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/db";
import { ForbiddenError } from "@/lib/core";
import { lookupInvite } from "./team";

/** The private beta gate and its waitlist (ported from vybd-agent; invites here are for one address each). */

/** Holds the token of the invite link someone is signing in from. */
export const INVITE_COOKIE = "vybd_invite";

/** The invite token in a path like /invite/<token>, if it is one. */
export function inviteTokenIn(path: string) {
  return path.match(/^\/invite\/([\w-]{20,100})(?:[?#]|$)/)?.[1] ?? null;
}

const list = (name: string) =>
  (process.env[name] ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

/** BETA_GATE=off opens sign-up to everyone. Any other value, or none, keeps the private beta. */
export const betaGateEnabled = () => process.env.BETA_GATE !== "off";

/** BETA_ALLOWLIST takes emails and whole domains: "ana@x.com,@vybd.co". */
function onAllowlist(email: string) {
  const domain = email.slice(email.lastIndexOf("@"));
  return list("OPERATOR_EMAILS").includes(email) || list("BETA_ALLOWLIST").some((e) => e === email || e === domain);
}

/**
 * Who may sign in during the private beta: allowlisted emails, existing accounts, people an operator approved,
 * and the person a still-open invite was sent to.
 */
export async function canSignIn(rawEmail: string, inviteToken?: string) {
  if (!betaGateEnabled()) return true;
  const email = rawEmail.trim().toLowerCase();
  if (onAllowlist(email)) return true;
  const [user, entry] = await Promise.all([
    db.query.users.findFirst({ where: eq(schema.users.email, email) }),
    db.query.waitlist.findFirst({ where: eq(schema.waitlist.email, email) }),
  ]);
  if (user || entry?.approvedAt) return true;
  const invite = inviteToken ? await lookupInvite(inviteToken) : null;
  return invite?.status === "open" && (!invite.email || invite.email.toLowerCase() === email);
}

export async function joinWaitlist(rawEmail: string, name?: string | null) {
  await db.insert(schema.waitlist).values({ email: rawEmail.trim().toLowerCase(), name: name ?? null }).onConflictDoNothing();
}

type Operator = { userId: string; role: "user" | "operator" };

function requireOperator(who: Operator) {
  if (who.role !== "operator") throw new ForbiddenError("Operators only");
}

export async function listWaitlist(who: Operator, { pending }: { pending: boolean }) {
  requireOperator(who);
  return db.query.waitlist.findMany({
    where: pending ? isNull(schema.waitlist.approvedAt) : undefined,
    orderBy: desc(schema.waitlist.createdAt),
    limit: 200,
  });
}

export async function approveWaitlist(who: Operator, email: string) {
  requireOperator(who);
  await db
    .update(schema.waitlist)
    .set({ approvedAt: new Date(), approvedBy: who.userId })
    .where(eq(schema.waitlist.email, email.trim().toLowerCase()));
}
