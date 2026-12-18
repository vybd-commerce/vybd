import { notFound } from "next/navigation";
import { CopyButton } from "@/components/workspace/copy-button";
import { timeAgo } from "@/components/workspace/format";
import { DraftActions } from "@/components/workspace/own-work";
import { requirePrincipal } from "@/lib/session";
import { copyView, memberCtx, type CopyView } from "@/lib/surfaces";

const CHANNEL_NAMES: Record<string, string> = { ad: "Ad", post: "Post", email: "Email", landing: "Landing page", rfq: "Request for quote", other: "Copy" };
const TITLE_NAMES: Record<string, string> = { email: "Subject", rfq: "Subject", ad: "Headline", landing: "Headline" };

type Draft = CopyView["mine"][number];

export default async function CopyPage({ params }: PageProps<"/brands/[brandId]/copy">) {
  const { brandId } = await params;
  const { userId } = await requirePrincipal(`/brands/${brandId}/copy`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await copyView(ctx);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">Copy</h1>
        <p className="mt-2 max-w-[560px] text-ink-2">
          Ads, posts, emails, landing text and requests for quote your Claude wrote with you. Each is checked against the brand&rsquo;s rules every time it&rsquo;s shown: banned words, prices, offers and length. Tone is
          Claude&rsquo;s judgement against the brand&rsquo;s voice. Yours are private, the owner included, until you share one with the team.
        </p>

        <section className="mt-8" aria-labelledby="mine-h">
          <h2 id="mine-h" className="text-[18px] font-semibold text-ink">
            Your drafts
          </h2>
          {view.mine.length === 0 ? (
            <p className="mt-3 rounded-2xl border border-dashed border-line px-4 py-6 text-center text-[14px] text-ink-3">
              None yet. Ask your Claude to write an ad, a post, an email or landing page copy for the brand.
            </p>
          ) : (
            <>
              <p className="mt-1 text-[13px] text-ink-3">Unshared drafts left untouched for {view.keepDays} days are deleted.</p>
              <ul className="mt-3 space-y-4">
                {view.mine.map((d) => (
                  <DraftCard key={d.id} brandId={brandId} d={d} />
                ))}
              </ul>
            </>
          )}
        </section>

        <section className="mt-10" aria-labelledby="shared-h">
          <h2 id="shared-h" className="text-[18px] font-semibold text-ink">
            Shared by the team
          </h2>
          {view.shared.length === 0 ? (
            <p className="mt-3 text-[14px] text-ink-3">Nothing shared by teammates yet.</p>
          ) : (
            <ul className="mt-3 space-y-4">
              {view.shared.map((d) => (
                <DraftCard key={d.id} brandId={brandId} d={d} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function DraftCard({ brandId, d }: { brandId: string; d: Draft }) {
  const full = d.title ? `${d.title}\n\n${d.body}` : d.body;
  return (
    <li className="rounded-2xl border border-line bg-bg p-4 md:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-[13px] font-medium text-ink-3">
          {CHANNEL_NAMES[d.channel] ?? "Copy"}
          {d.purpose && ` · ${d.purpose}`} · {d.by ? `${d.by}, shared ${timeAgo(d.sharedAt!)}` : timeAgo(d.updatedAt)}
        </p>
        <div className="flex items-center gap-2">
          {d.mine && <span className={`rounded-full px-2 py-0.5 text-[12px] font-medium ${d.sharedAt ? "bg-accent-soft text-ink" : "bg-subtle text-ink-2"}`}>{d.sharedAt ? "Shared with the team" : "Private"}</span>}
          <CopyButton value={full} />
        </div>
      </div>
      <div className="mt-3 rounded-xl border border-line px-4 py-3">
        {d.title && (
          <p className="text-[16px] font-semibold text-ink">
            <span className="sr-only">{TITLE_NAMES[d.channel] ?? "Title"}: </span>
            {d.title}
          </p>
        )}
        <p className={`whitespace-pre-wrap break-words text-[15px] leading-[1.55] text-body ${d.title ? "mt-1.5" : ""}`}>{d.body}</p>
      </div>
      <div className="mt-3 text-[13px]">
        {d.check.passed ? (
          <p className="font-medium text-ink-2">✓ Keeps the brand&rsquo;s rules</p>
        ) : (
          <>
            <p className="font-medium text-danger">Breaks a brand rule: fix before using</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-danger">
              {d.check.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </>
        )}
        {d.check.flags.length > 0 && (
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-ink-2">
            {d.check.flags.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        )}
      </div>
      {d.mine && <DraftActions brandId={brandId} draftId={d.id} shared={!!d.sharedAt} />}
    </li>
  );
}
