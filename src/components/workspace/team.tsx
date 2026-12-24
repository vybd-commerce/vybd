"use client";

import { useActionState, useState } from "react";
import { inviteAction, inviteLinkAction, joinAction, teamChangeAction, type JoinState, type TeamFormState } from "@/app/brands/team-actions";
import { CopyButton } from "./copy-button";

const input = "h-10 w-full rounded-lg border border-line bg-bg px-3 text-[15px] text-body outline-none focus:border-ink-3";
const ghost = "press h-9 shrink-0 rounded-full border border-line px-4 text-[14px] font-medium text-ink hover:border-ink-3 disabled:opacity-50";
const primary = "press h-10 shrink-0 rounded-full bg-accent px-5 text-[14px] font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60";
const initial: TeamFormState = { error: null, notice: null };
const ROLE_LABELS = { admin: "Admin", member: "Member" } as const;
type Role = keyof typeof ROLE_LABELS;

function Message({ state }: { state: TeamFormState }) {
  if (state.error)
    return (
      <p role="alert" className="text-[13px] text-danger">
        {state.error}
      </p>
    );
  if (state.notice)
    return (
      <p role="status" className="text-[13px] text-ink-2">
        {state.notice}
      </p>
    );
  return null;
}

/** Invite by email. Admins invite members only, and their invites go to the owner first. */
export function InviteForm({ brandId, roles, asks }: { brandId: string; roles: readonly Role[]; asks: boolean }) {
  const [state, action, pending] = useActionState(inviteAction, initial);
  return (
    <form action={action} className="rounded-2xl border border-line p-4 sm:p-5" aria-labelledby="invite-h">
      <input type="hidden" name="brandId" value={brandId} />
      <h2 id="invite-h" className="text-[16px] font-semibold text-ink">
        Invite someone
      </h2>
      <p className="text-[13px] text-ink-2">
        They get an email with a link that works for 7 days, only for that address.{asks && " Your invites go to the owner to approve first."}
      </p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <label htmlFor="invite-email" className="sr-only">
          Email address
        </label>
        <input id="invite-email" name="email" type="email" required maxLength={254} autoComplete="off" placeholder="name@example.com" className={`${input} sm:flex-1`} />
        {roles.length > 1 ? (
          <>
            <label htmlFor="invite-role" className="sr-only">
              Role
            </label>
            <select id="invite-role" name="role" defaultValue="member" className={`${input} sm:w-36`}>
              {roles.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </>
        ) : (
          <input type="hidden" name="role" value={roles[0]} />
        )}
        <button disabled={pending} className={primary}>
          {pending ? "Sending…" : asks ? "Ask to invite" : "Send invite"}
        </button>
      </div>
      <div className="mt-2">
        <Message state={state} />
      </div>
    </form>
  );
}

/** One link for the whole team. Only the owner may reset it; an admin's request for one goes to the owner. */
export function SharedInvite({ brandId, link, isOwner }: { brandId: string; link: { url: string; days: number } | null; isOwner: boolean }) {
  const [state, action, pending] = useActionState(inviteLinkAction, initial);
  return (
    <section className="rounded-2xl border border-line p-4 sm:p-5" aria-labelledby="share-h">
      <h2 id="share-h" className="text-[16px] font-semibold text-ink">
        Invite with a link
      </h2>
      <p className="text-[13px] text-ink-2">
        {link ? `Anyone with this link can join as a member. It works for ${link.days} more day${link.days === 1 ? "" : "s"}.` : "One link you can send to the whole team. People who open it join as members."}
      </p>
      {link && (
        <div className="mt-3 flex items-center gap-2 rounded-lg bg-subtle px-3 py-2">
          <code className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink">{link.url}</code>
          <CopyButton value={link.url} />
        </div>
      )}
      {(!link || isOwner) && (
        <form action={action} className="mt-3">
          <input type="hidden" name="brandId" value={brandId} />
          {link && <input type="hidden" name="renew" value="1" />}
          <button disabled={pending} className={link ? ghost : primary}>
            {pending ? "Working…" : link ? "Reset link" : isOwner ? "Create link" : "Ask for a link"}
          </button>
        </form>
      )}
      <div className="mt-2">
        <Message state={state} />
      </div>
    </section>
  );
}

/** The owner changes someone's role: pick, then Save. */
export function RoleSelect({ brandId, userId, role, name }: { brandId: string; userId: string; role: Role; name: string }) {
  const [state, action, pending] = useActionState(teamChangeAction, initial);
  const [value, setValue] = useState<Role>(role);
  return (
    <form action={action} className="flex flex-col items-stretch gap-1 sm:items-end">
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="op" value="role" />
      <input type="hidden" name="userId" value={userId} />
      <div className="flex gap-2">
        <label htmlFor={`role-${userId}`} className="sr-only">
          {name}&rsquo;s role
        </label>
        <select id={`role-${userId}`} name="role" value={value} onChange={(e) => setValue(e.target.value as Role)} className="h-9 rounded-full border border-line bg-bg px-3 text-[14px] text-ink outline-none focus:border-ink-3">
          {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r]}
            </option>
          ))}
        </select>
        {value !== role && (
          <button disabled={pending} className={ghost}>
            {pending ? "Saving…" : "Save"}
          </button>
        )}
      </div>
      <Message state={state} />
    </form>
  );
}

/** Remove someone, after a second click that says what happens. */
export function RemoveMember({ brandId, userId, name, asks }: { brandId: string; userId: string; name: string; asks: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const [state, action, pending] = useActionState(teamChangeAction, initial);
  if (state.notice) return <Message state={state} />;
  if (!confirming)
    return (
      <button type="button" onClick={() => setConfirming(true)} className="press h-9 shrink-0 rounded-full px-3 text-[14px] font-medium text-danger hover:bg-danger-soft">
        {asks ? "Ask to remove" : "Remove"}
      </button>
    );
  return (
    <form action={action} className="flex w-full flex-col gap-2 rounded-xl bg-subtle p-3 sm:w-auto">
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="op" value="remove" />
      <input type="hidden" name="userId" value={userId} />
      <p className="text-[13px] text-ink-2">
        {asks ? `Ask the owner to remove ${name}?` : `Remove ${name}? They lose access at once; their requests still waiting are closed. What they added stays.`}
      </p>
      <div className="flex gap-2">
        <button type="button" onClick={() => setConfirming(false)} className={ghost}>
          Cancel
        </button>
        <button disabled={pending} className="press h-9 shrink-0 rounded-full bg-danger px-4 text-[14px] font-medium text-white disabled:opacity-60">
          {pending ? "Removing…" : asks ? "Send request" : "Remove"}
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

export function RevokeInvite({ brandId, inviteId, email }: { brandId: string; inviteId: string; email: string }) {
  const [state, action, pending] = useActionState(teamChangeAction, initial);
  if (state.notice) return <Message state={state} />;
  return (
    <form action={action} className="flex flex-col items-stretch gap-1 sm:items-end">
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="op" value="revoke" />
      <input type="hidden" name="inviteId" value={inviteId} />
      <button disabled={pending} aria-label={`Cancel the invite to ${email}`} className={ghost}>
        {pending ? "Cancelling…" : "Cancel invite"}
      </button>
      <Message state={state} />
    </form>
  );
}

const JOIN_PROBLEMS: Record<string, string> = {
  wrong_email: "This invite is for a different email address. Sign out and sign in with the address it was sent to.",
  used: "This invite has already been used.",
  expired: "This invite has expired. Ask for a new one.",
  revoked: "This invite was cancelled.",
  invalid: "This invite link isn't valid.",
  signed_out: "Sign in first.",
};

/** Join the brand: a button, so opening the link (or a mail scanner opening it) never joins by itself. */
export function JoinButton({ token, brandName }: { token: string; brandName: string }) {
  const [state, action, pending] = useActionState<JoinState, FormData>(joinAction, { status: null });
  return (
    <form action={action} className="mt-6 flex flex-col gap-2">
      <input type="hidden" name="token" value={token} />
      <button disabled={pending} className={`${primary} w-full sm:w-auto sm:self-start`}>
        {pending ? "Joining…" : `Join ${brandName}`}
      </button>
      {state.status && JOIN_PROBLEMS[state.status] && (
        <p role="alert" className="text-[13px] text-danger">
          {JOIN_PROBLEMS[state.status]}
        </p>
      )}
    </form>
  );
}
