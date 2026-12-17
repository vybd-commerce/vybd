import Link from "next/link";
import { notFound } from "next/navigation";
import { BeliefEditor, SwitchBelief } from "@/components/workspace/beliefs";
import { timeAgo } from "@/components/workspace/format";
import { describeCheck, enforceOf } from "@/lib/policy";
import { requirePrincipal } from "@/lib/session";
import { BELIEF_KIND_NAMES, beliefView, memberCtx } from "@/lib/surfaces";

export default async function BeliefPage({ params }: PageProps<"/brands/[brandId]/beliefs/[beliefId]">) {
  const { brandId, beliefId } = await params;
  const { userId } = await requirePrincipal(`/brands/${brandId}/beliefs/${beliefId}`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await beliefView(ctx, beliefId);
  if (!view) notFound();
  const { belief: b } = view;
  const enforced = describeCheck(b.check);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[640px] px-4 py-8 md:px-8 md:py-12">
        <Link href={`/brands/${brandId}/beliefs`} className="text-[13px] text-ink-2 hover:text-ink">
          ← Beliefs
        </Link>
        <div className="mt-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <p className="text-[13px] font-medium uppercase tracking-wide text-ink-3">
            {BELIEF_KIND_NAMES[b.kind]}
            {!b.active && " · turned off"}
          </p>
          <span className="font-mono text-[12px] text-ink-3">
            v{b.version} · changed {timeAgo(b.updatedAt)}
          </span>
        </div>
        <h1 className={`mt-1 font-display text-[28px] leading-[1.2] tracking-[-0.01em] ${b.active ? "text-ink" : "text-ink-3"}`}>{b.text}</h1>
        {enforced && b.active && <p className="mt-2 inline-block rounded-lg bg-danger-soft px-3 py-1.5 text-[13px] text-danger">Enforced. {enforced}, from anyone.</p>}

        {b.active ? (
          <BeliefEditor brandId={brandId} beliefId={b.id} version={b.version} draft={{ kind: b.kind, text: b.text, enforce: enforceOf(b.check) }} appliesDirectly={view.appliesDirectly} />
        ) : (
          <p className="mt-6 text-[14px] text-ink-2">Turned off: agents don&rsquo;t see it and nothing is enforced. Turn it back on to edit it.</p>
        )}

        <div className="mt-8 border-t border-line pt-6">
          <SwitchBelief brandId={brandId} beliefId={b.id} version={b.version} active={b.active} enforced={!!enforced} appliesDirectly={view.appliesDirectly} />
        </div>

        <section className="mt-10" aria-labelledby="history">
          <h2 id="history" className="text-[16px] font-semibold text-ink">
            History
          </h2>
          <ol className="mt-3 space-y-3 border-l border-line pl-4">
            {view.versions.map((v) => (
              <li key={v.version} className="text-[14px]">
                <p className="font-mono text-[12px] text-ink-3">
                  v{v.version} · {v.authorName ?? "Someone"} · {timeAgo(v.createdAt)}
                  {!v.active && " · off"}
                </p>
                <p className="text-ink">{v.text}</p>
                {describeCheck(v.check) && <p className="text-[13px] text-ink-2">{describeCheck(v.check)}</p>}
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
}
