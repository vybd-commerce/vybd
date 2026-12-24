import { notFound } from "next/navigation";
import { timeAgo } from "@/components/workspace/format";
import { InviteForm, RemoveMember, RevokeInvite, RoleSelect, SharedInvite } from "@/components/workspace/team";
import { requirePrincipal } from "@/lib/session";
import { memberCtx, ROLE_ABOUT, ROLE_NAMES, teamView } from "@/lib/surfaces";

const days = (until: Date) => Math.max(1, Math.ceil((until.getTime() - Date.now()) / 86_400_000));

export default async function TeamPage({ params }: PageProps<"/brands/[brandId]/team">) {
  const { brandId } = await params;
  const { userId } = await requirePrincipal(`/brands/${brandId}/team`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await teamView(ctx);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">Team</h1>
        <p className="mt-2 max-w-[560px] text-ink-2">
          Who works in this brand. The owner changes the brand brain and decides requests; admins also see restricted items and invite members; members do the work, and their changes go to the owner.
        </p>

        {view.canInvite.length > 0 && (
          <div className="mt-8 space-y-4">
            <SharedInvite brandId={brandId} isOwner={!view.asks} link={view.sharedLink && { url: view.sharedLink.url, days: days(view.sharedLink.expiresAt) }} />
            <InviteForm brandId={brandId} roles={view.canInvite} asks={view.asks} />
          </div>
        )}

        <section className="mt-8" aria-labelledby="members-h">
          <h2 id="members-h" className="text-[13px] font-medium text-ink-3">
            {view.members.length} {view.members.length === 1 ? "person" : "people"}
          </h2>
          <ul className="mt-2 divide-y divide-line rounded-2xl border border-line">
            {view.members.map((m) => {
              const name = m.name || m.email || "Someone";
              const editable = view.canChangeRoles && m.role !== "owner" && m.userId !== view.me;
              return (
                <li key={m.userId} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-subtle text-[14px] font-semibold text-ink-2">
                      {name.slice(0, 1).toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-[15px] font-medium text-ink">
                        {name}
                        {m.userId === view.me && <span className="font-normal text-ink-3"> (you)</span>}
                      </p>
                      <p className="truncate text-[13px] text-ink-3">
                        {m.email}
                        {m.jobTitle ? ` · ${m.jobTitle}` : ""} · joined {timeAgo(m.joinedAt)}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pl-12 sm:pl-0">
                    {editable ? (
                      <RoleSelect brandId={brandId} userId={m.userId} role={m.role as "admin" | "member"} name={name} />
                    ) : (
                      <span title={ROLE_ABOUT[m.role]} className="rounded-full bg-subtle px-3 py-1 text-[13px] font-medium text-ink">
                        {ROLE_NAMES[m.role]}
                      </span>
                    )}
                    {m.canRemove && <RemoveMember brandId={brandId} userId={m.userId} name={name} asks={view.asks} />}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        {view.invites.length > 0 && (
          <section className="mt-8" aria-labelledby="invites-h">
            <h2 id="invites-h" className="text-[13px] font-medium text-ink-3">
              Waiting to join
            </h2>
            <ul className="mt-2 divide-y divide-line rounded-2xl border border-line">
              {view.invites.map((i) => (
                <li key={i.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[15px] text-ink">{i.email}</p>
                    <p className="text-[13px] text-ink-3">
                      {ROLE_NAMES[i.role]} · invited by {i.invitedBy ?? "someone"} {timeAgo(i.createdAt)} · link works {days(i.expiresAt)} more day{days(i.expiresAt) === 1 ? "" : "s"}
                    </p>
                  </div>
                  {(view.canChangeRoles || i.role === "member") && <RevokeInvite brandId={brandId} inviteId={i.id} email={i.email ?? ""} />}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[13px] text-ink-3">To send a fresh link, invite the same address again.</p>
          </section>
        )}
      </div>
    </div>
  );
}
