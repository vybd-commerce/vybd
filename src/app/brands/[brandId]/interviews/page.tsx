import { notFound } from "next/navigation";
import { timeAgo } from "@/components/workspace/format";
import { InterviewActions } from "@/components/workspace/own-work";
import { ASSUMPTION_LABELS, type Assumption } from "@/lib/interviews";
import { requirePrincipal } from "@/lib/session";
import { interviewsView, memberCtx, type InterviewsView } from "@/lib/surfaces";

type Interview = InterviewsView["mine"][number];
type Row = InterviewsView["insights"]["assumptions"][number];

const STANDING: Record<string, { text: string; className: string }> = {
  "holding up": { text: "Holding up", className: "bg-accent-soft text-ink" },
  "in doubt": { text: "In doubt", className: "bg-danger-soft text-danger" },
  mixed: { text: "Mixed", className: "bg-subtle text-ink-2" },
  untested: { text: "Not tested yet", className: "border border-dashed border-line text-ink-3" },
};
const VERDICT: Record<string, { text: string; className: string }> = {
  supports: { text: "Supports", className: "text-ink" },
  contradicts: { text: "Contradicts", className: "text-danger" },
  unclear: { text: "Unclear", className: "text-ink-3" },
};

const day = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" });

export default async function InterviewsPage({ params }: PageProps<"/brands/[brandId]/interviews">) {
  const { brandId } = await params;
  const { userId } = await requirePrincipal(`/brands/${brandId}/interviews`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await interviewsView(ctx);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">Interviews</h1>
        <p className="mt-2 max-w-[560px] text-ink-2">
          Customer interviews your Claude logged with you, and what they say about the brief. Yours are private, the owner included, until you share one with the team.
          Interviews never keep names or contact details.
        </p>

        <section className="mt-8" aria-labelledby="brief-h">
          <h2 id="brief-h" className="text-[18px] font-semibold text-ink">
            What they say about the brief
          </h2>
          <p className="mt-1 text-[13px] text-ink-3">
            From {view.insights.interviews} interview{view.insights.interviews === 1 ? "" : "s"}: yours and the ones teammates shared.
            {view.insights.note && ` ${view.insights.note}`}
          </p>
          {view.insights.assumptions.length === 0 ? (
            <p className="mt-3 rounded-2xl border border-dashed border-line px-4 py-6 text-center text-[14px] text-ink-3">
              The brief has nothing to test yet. Fill in who buys, the problem and the price first.
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-line rounded-2xl border border-line">
              {view.insights.assumptions.map((a) => (
                <AssumptionRow key={a.key} a={a} />
              ))}
            </ul>
          )}
        </section>

        <section className="mt-10" aria-labelledby="mine-h">
          <h2 id="mine-h" className="text-[18px] font-semibold text-ink">
            Your interviews
          </h2>
          {view.mine.length === 0 ? (
            <p className="mt-3 rounded-2xl border border-dashed border-line px-4 py-6 text-center text-[14px] text-ink-3">
              None yet. Ask your Claude for interview questions, then tell it how the interview went.
            </p>
          ) : (
            <>
              <p className="mt-1 text-[13px] text-ink-3">Unshared interviews left untouched for {view.keepDays} days are deleted.</p>
              <ul className="mt-3 space-y-4">
                {view.mine.map((i) => (
                  <InterviewCard key={i.id} brandId={brandId} i={i} />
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
              {view.shared.map((i) => (
                <InterviewCard key={i.id} brandId={brandId} i={i} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function AssumptionRow({ a }: { a: Row }) {
  const s = STANDING[a.standing];
  const counts = [a.supports && `${a.supports} for`, a.contradicts && `${a.contradicts} against`, a.unclear && `${a.unclear} unclear`].filter(Boolean).join(" · ");
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-[15px] font-semibold text-ink">{a.label}</h3>
        <span className={`rounded-full px-2 py-0.5 text-[12px] font-medium ${s.className}`}>{s.text}</span>
      </div>
      {a.statement && <p className="mt-0.5 text-[14px] text-ink-2">{a.statement}</p>}
      {counts && <p className="mt-1 text-[13px] text-ink-3">{counts}</p>}
      {a.evidence.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 text-[13px]">
          {a.evidence.map((e, n) => (
            <li key={n} className={VERDICT[e.verdict].className}>
              {VERDICT[e.verdict].text}: {e.text} <span className="text-ink-3">({e.who})</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function InterviewCard({ brandId, i }: { brandId: string; i: Interview }) {
  return (
    <li className="rounded-2xl border border-line bg-bg p-4 md:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-[13px] font-medium text-ink-3">
          {i.by ? `${i.by}, shared ${timeAgo(i.sharedAt!)}` : timeAgo(i.updatedAt)}
          {i.heldOn && ` · held ${day(i.heldOn)}`}
        </p>
        {i.mine && <span className={`rounded-full px-2 py-0.5 text-[12px] font-medium ${i.sharedAt ? "bg-accent-soft text-ink" : "bg-subtle text-ink-2"}`}>{i.sharedAt ? "Shared with the team" : "Private"}</span>}
      </div>
      <h3 className="mt-1 text-[17px] font-semibold text-ink">{i.who}</h3>

      {i.quotes.length > 0 && (
        <div className="mt-3 space-y-2">
          {i.quotes.map((q, n) => (
            <blockquote key={n} className="border-l-2 border-line pl-3 text-[14px] text-ink">
              &ldquo;{q}&rdquo;
            </blockquote>
          ))}
        </div>
      )}

      {i.findings.length > 0 && (
        <ul className="mt-3 space-y-1 text-[14px]">
          {i.findings.map((f, n) => (
            <li key={n}>
              <span className={`font-medium ${VERDICT[f.verdict].className}`}>
                {VERDICT[f.verdict].text}{f.verdict === "unclear" ? " on" : ""} {ASSUMPTION_LABELS[f.about as Assumption].toLowerCase()}:
              </span>{" "}
              <span className="text-ink-2">{f.evidence}</span>
            </li>
          ))}
        </ul>
      )}

      {i.notes && (
        <details className="mt-3 text-[14px]">
          <summary className="cursor-pointer text-ink-2">Notes</summary>
          <p className="mt-1 whitespace-pre-line text-ink-2">{i.notes}</p>
        </details>
      )}
      {i.mine && <InterviewActions brandId={brandId} interviewId={i.id} shared={!!i.sharedAt} />}
    </li>
  );
}
