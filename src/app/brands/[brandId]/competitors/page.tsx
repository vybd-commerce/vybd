import { notFound } from "next/navigation";
import { SecondLookForm } from "@/components/workspace/second-look";
import { timeAgo } from "@/components/workspace/format";
import { requirePrincipal } from "@/lib/session";
import { competitorsView, FIELD_NAMES, memberCtx } from "@/lib/surfaces";

export default async function CompetitorsPage({ params, searchParams }: PageProps<"/brands/[brandId]/competitors">) {
  const { brandId } = await params;
  const looked = (await searchParams).looked;
  const { userId } = await requirePrincipal(`/brands/${brandId}/competitors`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await competitorsView(ctx);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">Competitors</h1>
          <span className="font-mono text-[12px] text-ink-3">
            {view.competitors.length} competitor{view.competitors.length === 1 ? "" : "s"}
          </span>
        </div>
        <p className="mt-2 max-w-[560px] text-ink-2">
          What the brand knows about its rivals. Every fact came from research a teammate&rsquo;s Claude did, was checked against its source page, and was approved by the owner.
        </p>

        {typeof looked === "string" && /^\d+$/.test(looked) && (
          <p role="status" className="mt-6 rounded-lg bg-subtle px-3 py-2 text-[14px] text-ink">
            Thanks: sent to the owner{looked === "0" ? " with every flagged claim kept." : `, with ${looked} struck. The owner can’t approve what you struck.`}
          </p>
        )}

        {view.toReview.length > 0 && (
          <section className="mt-8" aria-labelledby="second-look">
            <h2 id="second-look" className="text-[18px] font-semibold text-ink">
              Waiting for your second look
            </h2>
            <p className="mt-1 max-w-[560px] text-[14px] text-ink-2">
              A teammate&rsquo;s Claude found these. Our server found each quote on its page, but prices, single sources and clashes need a second person before the owner
              decides.
            </p>
            <ul className="mt-4 space-y-4">
              {view.toReview.map((r) => (
                <li key={r.actionId} className="arrive rounded-2xl border border-line bg-bg p-5">
                  <p className="text-[13px] text-ink-2">
                    From {r.requestedByName}&rsquo;s research, {timeAgo(r.createdAt)}.
                  </p>
                  {r.reason && <p className="mt-2 border-l-2 border-line pl-3 text-[14px] text-ink-2">{r.reason}</p>}
                  <SecondLookForm brandId={brandId} actionId={r.actionId} claims={r.claims} />
                </li>
              ))}
            </ul>
          </section>
        )}

        {view.competitors.length === 0 ? (
          <div className="arrive mt-8 rounded-2xl border border-dashed border-line px-6 py-12 text-center">
            <p className="font-display text-[24px] text-ink">No competitors yet</p>
            <p className="mx-auto mt-1 max-w-[460px] text-ink-2">
              Ask your Claude to research the brand&rsquo;s competitors. It saves what it finds to your private research, checks it, and sends what passes to the owner.
            </p>
          </div>
        ) : (
          <ul className="mt-8 space-y-4" aria-label="Competitors">
            {view.competitors.map((c) => (
              <li key={c.id} className="arrive rounded-2xl border border-line bg-bg p-5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <h2 className="text-[18px] font-semibold text-ink">{c.name}</h2>
                  <span className="text-[12px] text-ink-3">
                    {c.facts.length} fact{c.facts.length === 1 ? "" : "s"}
                  </span>
                </div>
                <dl className="mt-3 divide-y divide-line rounded-xl border border-line">
                  {c.facts.map((f) => {
                    let site = f.sourceUrl;
                    try {
                      site = new URL(f.sourceUrl).hostname.replace(/^www\./, "");
                    } catch {}
                    return (
                      <div key={f.id} className="grid gap-1 px-4 py-3 sm:grid-cols-[150px_1fr] sm:gap-4">
                        <dt className="text-[13px] font-medium text-ink-2">{FIELD_NAMES[f.field] ?? f.field}</dt>
                        <dd className="min-w-0 text-[14px]">
                          <span className="block text-ink">{f.claim}</span>
                          <span className="mt-1 block text-[12px] text-ink-3">
                            <a href={f.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="underline underline-offset-2 hover:text-ink">
                              {site}
                            </a>
                            {` · checked ${f.checkedAt.toISOString().slice(0, 10)}`}
                            {f.sources >= 2 && ` · ${f.sources} websites agree`}
                          </span>
                          {f.outOfDate && (
                            <span className="mt-1.5 inline-block rounded-full bg-danger-soft px-2 py-0.5 text-[12px] font-medium text-danger">May be out of date</span>
                          )}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
