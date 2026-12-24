import { redirect } from "next/navigation";
import { auth, emailEnabled, emailIsConsole, githubEnabled, googleEnabled } from "@/auth";
import { openInviteAction, signInWithEmail, signInWithGitHub, signInWithGoogle } from "@/app/actions";
import { Wordmark } from "@/components/wordmark";
import { signInProblem } from "./errors";
import { sanitizeNext } from "./safe-next";

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const params = await searchParams;
  const next = sanitizeNext(params.next);
  const session = await auth();
  if (session?.user) redirect(next);
  // Auth.js appends "?provider=…" to our verifyRequest URL, so `sent` arrives as "1?provider=email".
  const sent = typeof params.sent === "string" && params.sent.startsWith("1");
  const waitlisted = (typeof params.waitlist === "string" && params.waitlist.startsWith("1")) || params.error === "AccessDenied";
  const failed = typeof params.error === "string" && !waitlisted;

  return (
    <main className="flex min-h-full items-center justify-center px-4 py-16">
      <div className="w-full max-w-[340px]">
        <Wordmark />
        <h1 className="mt-10 text-[26px] font-display font-normal tracking-[-0.015em]">
          {waitlisted ? "You’re on the list" : sent ? "Check your email" : "Sign in to Vybd"}
        </h1>
        <p className="mt-2 text-ink-2">
          {waitlisted
            ? "Vybd is in private beta. We saved your spot and will let you in soon. Got an invite? Paste it here to go straight in."
            : sent
            ? emailIsConsole
              ? "We sent you a sign-in link. In development it is printed in the server log."
              : "We sent you a sign-in link. It works for one hour."
            : "Build a brand with your team, each from your own Claude or ChatGPT."}
        </p>
        {failed && (
          <p role="alert" className="mt-4 rounded-lg bg-subtle px-3 py-2 text-[13px] text-ink-2">
            {signInProblem(String(params.error))}
          </p>
        )}
        {waitlisted && (
          <form action={openInviteAction} className="mt-6 space-y-3">
            <label className="block">
              <span className="mb-1.5 block text-[13px] text-ink-2">Invite link</span>
              <input name="invite" required maxLength={500} autoComplete="off" placeholder="https://…/invite/…" className="h-10 w-full rounded-lg border border-line px-3 outline-none focus:border-focus" />
            </label>
            <button className="h-10 w-full rounded-full bg-accent font-medium text-accent-ink hover:bg-accent-hover">Open my invite</button>
            {params.invite === "invalid" && (
              <p role="alert" className="text-[13px] text-danger">That isn’t an invite link. Copy the whole link and try again.</p>
            )}
          </form>
        )}
        {!sent && !waitlisted && (
          <div className="mt-8 space-y-3">
            {googleEnabled && (
              <form action={signInWithGoogle}>
                <input type="hidden" name="next" value={next} />
                <button className="h-10 w-full rounded-lg border border-line font-medium hover:bg-subtle">
                  Continue with Google
                </button>
              </form>
            )}
            {githubEnabled && (
              <form action={signInWithGitHub}>
                <input type="hidden" name="next" value={next} />
                <button className="h-10 w-full rounded-lg border border-line font-medium hover:bg-subtle">
                  Continue with GitHub
                </button>
              </form>
            )}
            {emailEnabled && (
            <form action={signInWithEmail} className="space-y-3">
              <input type="hidden" name="next" value={next} />
              <label className="block">
                <span className="mb-1.5 block text-[13px] text-ink-2">Email</span>
                <input
                  name="email"
                  type="email"
                  required
                  autoComplete="email"
                  placeholder="you@example.com"
                  className="h-10 w-full rounded-lg border border-line px-3 outline-none focus:border-focus"
                />
              </label>
              <button className="h-10 w-full rounded-full bg-accent font-medium text-accent-ink hover:bg-accent-hover">
                Email me a sign-in link
              </button>
            </form>
            )}
            {!emailEnabled && !googleEnabled && !githubEnabled && (
              <p className="text-[13px] text-ink-3">Sign-in is not configured yet.</p>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
