import { DrizzleAdapter } from "@auth/drizzle-adapter";
import { eq } from "drizzle-orm";
import NextAuth from "next-auth";
import GitHub from "next-auth/providers/github";
import Google from "next-auth/providers/google";
import Resend from "next-auth/providers/resend";
import type { Provider } from "next-auth/providers";
import { db, schema } from "@/db";

// Ported from vybd-agent without the private-beta gate and referral tracking.

function operatorEmails() {
  return (process.env.OPERATOR_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

// Development magic link: printed to the server log instead of emailed.
const consoleMagicLink: Provider = {
  id: "email",
  type: "email",
  name: "Email",
  maxAge: 60 * 60,
  async sendVerificationRequest({ identifier, url }) {
    console.log(`\n[auth] Magic link for ${identifier}:\n${url}\n`);
  },
};

const providers: Provider[] = [];
if (process.env.AUTH_RESEND_KEY && process.env.AUTH_EMAIL_FROM) {
  providers.push(Resend({ id: "email", from: process.env.AUTH_EMAIL_FROM, maxAge: 60 * 60 }));
} else if (process.env.NODE_ENV !== "production") {
  providers.push(consoleMagicLink);
}
export const emailEnabled = providers.length > 0;
export const emailIsConsole = providers[0] === consoleMagicLink;

export const googleEnabled = Boolean(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET);
if (googleEnabled) providers.push(Google);
export const githubEnabled = Boolean(process.env.AUTH_GITHUB_ID && process.env.AUTH_GITHUB_SECRET);
if (githubEnabled) providers.push(GitHub);

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: DrizzleAdapter(db, {
    usersTable: schema.users,
    accountsTable: schema.accounts,
    sessionsTable: schema.sessions,
    verificationTokensTable: schema.verificationTokens,
  }),
  providers,
  session: { strategy: "database" },
  pages: { signIn: "/login", verifyRequest: "/login?sent=1", error: "/login" },
  callbacks: {
    signIn({ user }) {
      return Boolean(user.email);
    },
    session({ session, user }) {
      session.user.id = user.id;
      session.user.role = (user as { role?: "user" | "operator" }).role ?? "user";
      return session;
    },
  },
  events: {
    async signIn({ user, account }) {
      if (!user.id) return;
      const set: Partial<typeof schema.users.$inferInsert> = {};
      if (user.email && operatorEmails().includes(user.email.toLowerCase())) set.role = "operator";
      const existing = await db.query.users.findFirst({ where: eq(schema.users.id, user.id) });
      if (existing && !existing.authProvider && account?.provider) set.authProvider = account.provider;
      if (Object.keys(set).length) await db.update(schema.users).set(set).where(eq(schema.users.id, user.id));
    },
  },
});
