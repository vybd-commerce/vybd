import { notFound } from "next/navigation";
import { timeAgo } from "@/components/workspace/format";
import { BrainstormActions, ShortlistToggle } from "@/components/workspace/own-work";
import { requirePrincipal } from "@/lib/session";
import { ideasView, memberCtx, type IdeasView } from "@/lib/surfaces";

const KIND_NAMES: Record<string, string> = { name: "Names", product: "Products", angle: "Angles", tagline: "Taglines", other: "Ideas" };

type Card = IdeasView["mine"][number];

const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;

export default async function IdeasPage({ params }: PageProps<"/brands/[brandId]/ideas">) {
  const { brandId } = await params;
  const { userId } = await requirePrincipal(`/brands/${brandId}/ideas`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await ideasView(ctx);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">Ideas</h1>
        <p className="mt-2 max-w-[560px] text-ink-2">
          Brainstorms your Claude ran with you: names, products, angles and taglines, scored against the brief. Ideas that break a brand rule are never saved. Yours are private, the owner included, until you share one with the team.
        </p>

        <section className="mt-8" aria-labelledby="mine-h">
          <h2 id="mine-h" className="text-[18px] font-semibold text-ink">
            Your brainstorms
          </h2>
          {view.mine.length === 0 ? (
            <p className="mt-3 rounded-2xl border border-dashed border-line px-4 py-6 text-center text-[14px] text-ink-3">
              None yet. Ask your Claude to brainstorm names, products, angles or taglines for the brand.
            </p>
          ) : (
            <>
              <p className="mt-1 text-[13px] text-ink-3">Unshared ideas you haven&rsquo;t starred are deleted {view.keepDays} days after they&rsquo;re saved.</p>
              <ul className="mt-3 space-y-4">
                {view.mine.map((b) => (
                  <Brainstorm key={b.id} brandId={brandId} b={b} />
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
              {view.shared.map((b) => (
                <Brainstorm key={b.id} brandId={brandId} b={b} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function Brainstorm({ brandId, b }: { brandId: string; b: Card }) {
  return (
    <li className="rounded-2xl border border-line bg-bg p-4 md:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-[13px] font-medium text-ink-3">
          {KIND_NAMES[b.kind] ?? "Ideas"} · {b.by ? `${b.by}, shared ${timeAgo(b.sharedAt!)}` : timeAgo(b.updatedAt)}
        </p>
        {b.mine && <span className={`rounded-full px-2 py-0.5 text-[12px] font-medium ${b.sharedAt ? "bg-accent-soft text-ink" : "bg-subtle text-ink-2"}`}>{b.sharedAt ? "Shared with the team" : "Private"}</span>}
      </div>
      <h3 className="mt-1 text-[17px] font-semibold text-ink">{b.topic}</h3>
      <ul className="mt-3 divide-y divide-line rounded-xl border border-line">
        {b.ideas.map((i) => (
          <li key={i.id} className="flex items-start gap-2 px-3 py-2.5">
            {b.mine ? (
              <ShortlistToggle brandId={brandId} ideaId={i.id} on={i.shortlisted} text={i.text} />
            ) : (
              <span className={`grid size-9 shrink-0 place-items-center text-[18px] ${i.shortlisted ? "text-accent" : "text-transparent"}`} aria-label={i.shortlisted ? "Shortlisted" : undefined}>
                ★
              </span>
            )}
            <div className="min-w-0 flex-1 pt-1.5">
              <p className="break-words text-[15px] font-medium text-ink">
                {i.text}
                {i.priceCents != null && <span className="ml-2 font-normal text-ink-2">{money(i.priceCents)}</span>}
              </p>
              {i.why && <p className="mt-0.5 text-[14px] text-ink-2">{i.why}</p>}
              <p className="mt-1 text-[13px] text-ink-3">
                {i.scores ? (
                  <>
                    Claude&rsquo;s score {i.total}/15 <span className="text-ink-3">(fit {i.scores.fit} · fresh {i.scores.fresh} · clear {i.scores.clear})</span>
                  </>
                ) : (
                  "Not scored"
                )}
                {i.flags.map((f) => (
                  <span key={f} className="ml-2 font-medium text-danger">
                    {f}
                  </span>
                ))}
              </p>
            </div>
          </li>
        ))}
      </ul>
      {b.mine && <BrainstormActions brandId={brandId} brainstormId={b.id} shared={!!b.sharedAt} />}
    </li>
  );
}
