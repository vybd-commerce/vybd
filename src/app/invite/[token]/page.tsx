import Link from "next/link";
import { auth } from "@/auth";
import { signOutAction } from "@/app/actions";
import { Wordmark } from "@/components/wordmark";
import { JoinButton } from "@/components/workspace/team";
import { lookupInvite } from "@/lib/identity";

const ROLE_WORDS = { owner: "the owner", admin: "an admin", member: "a member" } as const;
const CLOSED = {
  used: "This invite has already been used.",
  expired: "This invite has expired. Ask whoever invited you for a new one.",
  revoked: "This invite was cancelled.",
} as const;

/** An invite link from the Team page's email. Opening it changes nothing; joining is a button press. */
export default async function InvitePage({ params }: PageProps<"/invite/[token]">) {
  const { token } = await params;
  const invite = /^[\w-]{20,100}$/.test(token) ? await lookupInvite(token) : null;
  const session = await auth();
  const me = session?.user?.email?.toLowerCase() ?? null;
  const here = `/invite/${token}`;

  return (
    <main className="flex min-h-full items-center justify-center px-4 py-16">
      <div className="w-full max-w-[400px]">
        <Wordmark />
        {!invite ? (
          <>
            <h1 className="mt-10 font-display text-[26px] tracking-[-0.015em]">This invite link isn&rsquo;t valid</h1>
            <p className="mt-2 text-ink-2">Check that you opened the whole link from the email, or ask for a new invite.</p>
          </>
        ) : (
          <>
            <h1 className="mt-10 font-display text-[26px] tracking-[-0.015em]">Join {invite.brandName}</h1>
            <p className="mt-2 text-ink-2">
              {invite.invitedBy ?? "Someone"} invited {invite.email ?? "you"} to join as {ROLE_WORDS[invite.role]}. You&rsquo;ll build it together, each from your own Claude or ChatGPT.
            </p>
            {invite.status !== "open" ? (
              <p role="alert" className="mt-6 rounded-lg bg-subtle px-3 py-2 text-[14px] text-ink-2">
                {CLOSED[invite.status]}
              </p>
            ) : !me ? (
              <Link href={`/login?next=${encodeURIComponent(here)}`} className="press mt-6 inline-flex h-10 items-center rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover">
                {invite.email ? `Sign in as ${invite.email} to join` : "Sign in to join"}
              </Link>
            ) : invite.email && me !== invite.email.toLowerCase() ? (
              <div className="mt-6 rounded-lg bg-subtle px-3 py-3 text-[14px] text-ink-2">
                <p>
                  You&rsquo;re signed in as {me}, but this invite is for {invite.email}.
                </p>
                <form action={signOutAction} className="mt-2">
                  <input type="hidden" name="next" value={here} />
                  <button className="font-medium text-ink underline underline-offset-2">Sign out and use {invite.email}</button>
                </form>
              </div>
            ) : (
              <JoinButton token={token} brandName={invite.brandName} />
            )}
          </>
        )}
      </div>
    </main>
  );
}
