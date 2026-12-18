import { notFound } from "next/navigation";
import { timeAgo } from "@/components/workspace/format";
import { PersonaActions } from "@/components/workspace/own-work";
import { requirePrincipal } from "@/lib/session";
import { memberCtx, personasView, type PersonasView } from "@/lib/surfaces";

type Persona = PersonasView["mine"][number];

const siteOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** How much evidence a persona rests on, in words. */
function grounding(p: Persona) {
  const fromInterviews = p.quotes.filter((q) => q.source === "interview").length;
  const fromReviews = p.quotes.length - fromInterviews;
  if (!p.quotes.length) return "A guess from the brief: no quotes yet.";
  const parts = [fromInterviews && `${fromInterviews} interview quote${fromInterviews === 1 ? "" : "s"}`, fromReviews && `${fromReviews} review quote${fromReviews === 1 ? "" : "s"}`].filter(Boolean);
  return `Backed by ${parts.join(" and ")}, each checked at its source.`;
}

export default async function PersonasPage({ params }: PageProps<"/brands/[brandId]/personas">) {
  const { brandId } = await params;
  const { userId } = await requirePrincipal(`/brands/${brandId}/personas`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await personasView(ctx);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">Personas</h1>
        <p className="mt-2 max-w-[560px] text-ink-2">
          The brand&rsquo;s buyers, as your Claude drew them with you from the brief, your interviews and customer reviews. Every quote was checked where it came from.
          Yours are private, the owner included, until you share one with the team.
        </p>

        <section className="mt-8" aria-labelledby="mine-h">
          <h2 id="mine-h" className="text-[18px] font-semibold text-ink">
            Your personas
          </h2>
          {view.mine.length === 0 ? (
            <p className="mt-3 rounded-2xl border border-dashed border-line px-4 py-6 text-center text-[14px] text-ink-3">
              None yet. Ask your Claude who the brand&rsquo;s buyers are; it works best after a few interviews.
            </p>
          ) : (
            <>
              <p className="mt-1 text-[13px] text-ink-3">Unshared personas left untouched for {view.keepDays} days are deleted.</p>
              <ul className="mt-3 space-y-4">
                {view.mine.map((p) => (
                  <PersonaCard key={p.id} brandId={brandId} p={p} />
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
              {view.shared.map((p) => (
                <PersonaCard key={p.id} brandId={brandId} p={p} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function PersonaCard({ brandId, p }: { brandId: string; p: Persona }) {
  const facts = [
    ["Situation", p.situation],
    ["Buys at", p.buysWhere],
    ["Pays today", p.pays],
  ].filter((f): f is [string, string] => !!f[1]);
  return (
    <li className="rounded-2xl border border-line bg-bg p-4 md:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-[13px] font-medium text-ink-3">{p.by ? `${p.by}, shared ${timeAgo(p.sharedAt!)}` : timeAgo(p.updatedAt)}</p>
        {p.mine && <span className={`rounded-full px-2 py-0.5 text-[12px] font-medium ${p.sharedAt ? "bg-accent-soft text-ink" : "bg-subtle text-ink-2"}`}>{p.sharedAt ? "Shared with the team" : "Private"}</span>}
      </div>
      <h3 className="mt-1 text-[17px] font-semibold text-ink">{p.name}</h3>
      <p className="mt-1 text-[14px] text-ink-2">{p.summary}</p>

      {facts.length > 0 && (
        <dl className="mt-3 space-y-1 text-[14px]">
          {facts.map(([k, v]) => (
            <div key={k} className="sm:flex sm:gap-2">
              <dt className="shrink-0 text-ink-3 sm:w-24">{k}</dt>
              <dd className="text-ink">{v}</dd>
            </div>
          ))}
        </dl>
      )}

      {(p.goals.length > 0 || p.frustrations.length > 0) && (
        <div className="mt-3 grid gap-3 text-[14px] sm:grid-cols-2">
          {[
            ["Wants", p.goals],
            ["Frustrated by", p.frustrations],
          ].map(([title, list]) =>
            (list as string[]).length ? (
              <div key={title as string}>
                <p className="text-[13px] font-medium text-ink-3">{title as string}</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-ink">
                  {(list as string[]).map((g) => (
                    <li key={g}>{g}</li>
                  ))}
                </ul>
              </div>
            ) : null,
          )}
        </div>
      )}

      {p.quotes.length > 0 && (
        <div className="mt-3 space-y-2">
          {p.quotes.map((q) => (
            <blockquote key={q.text} className="border-l-2 border-line pl-3 text-[14px] text-ink">
              &ldquo;{q.text}&rdquo;{" "}
              <span className="text-[13px] text-ink-3">
                {q.source === "interview" ? (
                  `(${q.who ?? "an interview"})`
                ) : (
                  <a href={q.url} target="_blank" rel="noopener noreferrer" className="underline decoration-line underline-offset-2 hover:text-ink">
                    ({siteOf(q.url!)})
                  </a>
                )}
              </span>
            </blockquote>
          ))}
        </div>
      )}
      <p className="mt-2 text-[13px] text-ink-3">{grounding(p)}</p>
      {p.mine && <PersonaActions brandId={brandId} personaId={p.id} shared={!!p.sharedAt} />}
    </li>
  );
}
