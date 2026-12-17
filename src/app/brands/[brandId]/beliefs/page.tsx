import Link from "next/link";
import { notFound } from "next/navigation";
import type { Belief } from "@/lib/policy";
import { requirePrincipal } from "@/lib/session";
import { beliefsView, memberCtx } from "@/lib/surfaces";
import { describeCheck } from "@/lib/policy";

const SECTIONS = [
  { kind: "voice", title: "Voice", help: "How the brand speaks." },
  { kind: "value", title: "Values", help: "What it stands for." },
  { kind: "rule", title: "Rules", help: "What it never does. Enforced rules block any change that breaks them, from anyone." },
] as const;

export default async function BeliefsPage({ params, searchParams }: PageProps<"/brands/[brandId]/beliefs">) {
  const { brandId } = await params;
  const sp = await searchParams;
  const { userId } = await requirePrincipal(`/brands/${brandId}/beliefs`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await beliefsView(ctx);
  const base = `/brands/${brandId}/beliefs`;
  const added = typeof sp.added === "string" ? sp.added : null;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">Beliefs</h1>
          <Link href={`${base}/new`} className="press flex h-10 shrink-0 items-center justify-center rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover">
            {view.appliesDirectly ? "Add belief" : "Suggest a belief"}
          </Link>
        </div>
        <p className="mt-2 max-w-[560px] text-ink-2">
          The brand&rsquo;s voice, values and rules. Every agent and connected AI app reads them before it writes or changes anything.
          {!view.appliesDirectly && " Your changes go to the owner to approve."}
        </p>
        {added && <p className="mt-4 rounded-lg bg-subtle px-3 py-2 text-[14px] text-ink">Added. Agents follow it from now on.</p>}

        {SECTIONS.map((s) => {
          const items = view.on.filter((b) => b.kind === s.kind);
          return (
            <section key={s.kind} className="mt-8" aria-labelledby={`h-${s.kind}`}>
              <div className="flex items-baseline justify-between gap-3">
                <h2 id={`h-${s.kind}`} className="text-[18px] font-semibold text-ink">
                  {s.title}
                </h2>
                <Link href={`${base}/new?kind=${s.kind}`} className="text-[13px] text-ink-2 hover:text-ink">
                  + Add
                </Link>
              </div>
              <p className="text-[13px] text-ink-3">{s.help}</p>
              {items.length === 0 ? (
                <p className="mt-3 rounded-xl border border-dashed border-line px-4 py-4 text-[14px] text-ink-3">None yet.</p>
              ) : (
                <ul className="mt-3 divide-y divide-line rounded-2xl border border-line">
                  {items.map((b) => (
                    <BeliefRow key={b.id} b={b} href={`${base}/${b.id}`} highlight={b.id === added} />
                  ))}
                </ul>
              )}
            </section>
          );
        })}

        {view.off.length > 0 && (
          <section className="mt-10" aria-labelledby="h-off">
            <h2 id="h-off" className="text-[16px] font-semibold text-ink-2">
              Turned off
            </h2>
            <p className="text-[13px] text-ink-3">Kept with their history. Agents don&rsquo;t see them and nothing is enforced.</p>
            <ul className="mt-3 divide-y divide-line rounded-2xl border border-line">
              {view.off.map((b) => (
                <BeliefRow key={b.id} b={b} href={`${base}/${b.id}`} muted />
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

function BeliefRow({ b, href, highlight, muted }: { b: Belief; href: string; highlight?: boolean; muted?: boolean }) {
  const enforced = describeCheck(b.check);
  return (
    <li>
      <Link href={href} className={`press flex flex-col gap-1 px-4 py-3 hover:bg-subtle sm:flex-row sm:items-baseline sm:justify-between sm:gap-4 ${highlight ? "bg-subtle" : ""}`}>
        <span className={`min-w-0 ${muted ? "text-ink-3" : "text-ink"}`}>{b.text}</span>
        <span className="flex shrink-0 items-center gap-2 text-[12px]">
          {enforced && !muted && <span className="rounded-full bg-danger-soft px-2 py-0.5 font-medium text-danger">Enforced</span>}
          {muted && <span className="rounded-full bg-subtle px-2 py-0.5 text-ink-3">{b.kind}</span>}
          <span className="font-mono text-ink-3">v{b.version}</span>
        </span>
      </Link>
    </li>
  );
}
