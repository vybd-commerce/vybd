import { notFound } from "next/navigation";
import { DecideButtons } from "@/components/workspace/decide";
import { SURFACE_NAMES, timeAgo, timeLeft, toolTitle } from "@/components/workspace/format";
import { requirePrincipal } from "@/lib/session";
import { approvalsView, memberCtx } from "@/lib/surfaces";

export default async function ApprovalsPage({ params }: PageProps<"/brands/[brandId]/approvals">) {
  const { brandId } = await params;
  const { userId } = await requirePrincipal(`/brands/${brandId}/approvals`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await approvalsView(ctx);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">Approvals</h1>
        <p className="mt-2 max-w-[520px] text-ink-2">
          Nothing on this list has happened yet. Approve it and it runs once; reject it and whoever asked is told. Requests expire after 72 hours.
        </p>

        {view.items.length === 0 ? (
          <div className="arrive mt-10 rounded-2xl border border-dashed border-line px-6 py-12 text-center">
            <p className="font-display text-[24px] text-ink">You&rsquo;re all caught up</p>
            <p className="mt-1 text-ink-2">When an agent, an AI app or a member wants to change something, it shows up here first.</p>
          </div>
        ) : (
          <ul className="mt-8 space-y-4" aria-label="Waiting for a decision">
            {view.items.map((i) => (
              <li key={i.approvalId} className="arrive rounded-2xl border border-line bg-bg p-5 shadow-[0_1px_3px_rgb(15_27_51/0.06)]">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <h2 className="text-[16px] font-semibold text-ink">{toolTitle(i.tool)}</h2>
                  <span className="font-mono text-[12px] text-ink-3">{i.actionClass.replace(/_/g, " ")}</span>
                </div>
                <p className="mt-1 text-[13px] text-ink-2">
                  {i.byPerson
                    ? `Proposed by ${i.requestedByName} on the web, ${timeAgo(i.createdAt)}.`
                    : i.surface === "mcp"
                      ? `Asked by an AI app ${i.requestedByName} connected (${SURFACE_NAMES.mcp}), ${timeAgo(i.createdAt)}.`
                      : `Asked by your brand agent for ${i.requestedByName}, from ${SURFACE_NAMES[i.surface] ?? i.surface}, ${timeAgo(i.createdAt)}.`}
                </p>

                {typeof i.input.reason === "string" && i.input.reason.trim() && (
                  <p className="mt-3 border-l-2 border-line pl-3 text-[14px] text-ink-2">
                    <span className="sr-only">Their note: </span>
                    {i.input.reason}
                  </p>
                )}

                {i.tainted && (
                  <p className="mt-3 rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">
                    This run read content from outside your brand (a web page). Check the change carefully.
                  </p>
                )}

                {i.changes ? (
                  <dl className="mt-4 divide-y divide-line rounded-xl border border-line">
                    {i.changes.map((ch) => (
                      <div key={ch.key} className="grid gap-1 px-4 py-3 sm:grid-cols-[140px_1fr] sm:gap-4">
                        <dt className="text-[13px] font-medium text-ink-2">{ch.label}</dt>
                        <dd className="text-[14px]">
                          {ch.from && (
                            <span className="block text-ink-3 line-through decoration-ink-3/60">
                              <span className="sr-only">Was: </span>
                              {ch.from}
                            </span>
                          )}
                          <span className="block text-ink">
                            <span className="sr-only">Becomes: </span>
                            {ch.to ?? <em className="text-ink-3">cleared</em>}
                          </span>
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <pre className="mt-4 overflow-x-auto rounded-xl bg-subtle p-4 font-mono text-[12px] text-ink-2">{JSON.stringify(i.input, null, 2)}</pre>
                )}

                {i.reasons.length > 0 && (
                  <div className="mt-4">
                    <h3 className="text-[12px] font-medium text-ink-3">Why it needs you</h3>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13px] text-ink-2">
                      {i.reasons.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="mt-5 flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-[12px] text-ink-3">Expires in {timeLeft(i.expiresAt)}</p>
                  {view.canDecide ? (
                    <DecideButtons brandId={brandId} approvalId={i.approvalId} />
                  ) : (
                    <p className="text-[13px] text-ink-2">Waiting for an owner or admin to decide.</p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
