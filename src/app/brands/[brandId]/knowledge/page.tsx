import Link from "next/link";
import { notFound } from "next/navigation";
import { timeAgo } from "@/components/workspace/format";
import { AddKnowledge } from "@/components/workspace/knowledge";
import { ACCEPTED } from "@/lib/knowledge";
import { requirePrincipal } from "@/lib/session";
import { knowledgeView, memberCtx, VISIBILITY_LABELS } from "@/lib/surfaces";

export default async function KnowledgePage({ params, searchParams }: PageProps<"/brands/[brandId]/knowledge">) {
  const { brandId } = await params;
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : "";
  const onlyStale = sp.show === "stale";
  const { userId } = await requirePrincipal(`/brands/${brandId}/knowledge`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await knowledgeView(ctx, q, { onlyStale });
  const base = `/brands/${brandId}/knowledge`;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">Knowledge</h1>
          <span className="font-mono text-[12px] text-ink-3">
            {view.total} item{view.total === 1 ? "" : "s"}
          </span>
        </div>
        <p className="mt-2 max-w-[560px] text-ink-2">
          Everything the brand knows beyond the brief: documents, decisions and research. Agents and connected AI apps search it and cite it.
          {!view.appliesDirectly && " Only the owner changes it directly, so what you add goes to them for approval."}
        </p>

        {sp.deleted === "1" && <p className="mt-4 rounded-lg bg-subtle px-3 py-2 text-[14px] text-ink">Deleted.</p>}

        <AddKnowledge brandId={brandId} appliesDirectly={view.appliesDirectly} canChooseRestricted={view.canChooseRestricted} accept={ACCEPTED} choices={view.replaceChoices} />

        <form action={base} role="search" className="mt-8 flex gap-2">
          <label htmlFor="kq" className="sr-only">
            Search knowledge
          </label>
          <input
            id="kq"
            name="q"
            type="search"
            defaultValue={view.query}
            placeholder="Search, e.g. wick supplier"
            className="h-10 min-w-0 flex-1 rounded-full border border-line bg-bg px-4 text-[15px] text-body outline-none focus:border-ink-3"
          />
          <button className="press h-10 shrink-0 rounded-full border border-line px-4 font-medium text-ink hover:border-ink-3">Search</button>
        </form>

        {view.hits ? (
          <section className="mt-6" aria-label="Search results">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-[13px] font-medium text-ink-3">
                {view.hits.length ? `${view.hits.length} match${view.hits.length === 1 ? "" : "es"} for “${view.query}”` : `Nothing matches “${view.query}”`}
              </h2>
              <Link href={base} className="text-[13px] text-ink-2 underline underline-offset-2 hover:text-ink">
                Clear
              </Link>
            </div>
            <ul className="mt-3 space-y-3">
              {view.hits.map((h) => (
                <li key={h.itemId}>
                  <Link href={`${base}/${h.itemId}`} className="press block rounded-2xl border border-line bg-bg p-4 hover:border-ink-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <h3 className="font-semibold text-ink">{h.title}</h3>
                      <span className="font-mono text-[12px] text-ink-3">v{h.version}</span>
                    </div>
                    <p className="mt-1 line-clamp-4 whitespace-pre-line text-[14px] text-ink-2">{h.passage}</p>
                    <p className="mt-2 text-[12px] text-ink-3">
                      {h.staleWhy && <Badge>May be out of date</Badge>}
                      {VISIBILITY_LABELS[h.visibility]}
                      {h.origin && ` · from ${h.origin}`}
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : view.items.length === 0 && view.onlyStale ? (
          <div className="mt-6 rounded-2xl border border-dashed border-line px-6 py-10 text-center">
            <p className="text-ink">Nothing is out of date.</p>
            <Link href={base} className="mt-2 inline-block text-[14px] text-ink-2 underline underline-offset-2 hover:text-ink">
              Show everything
            </Link>
          </div>
        ) : view.items.length === 0 ? (
          <div className="arrive mt-8 rounded-2xl border border-dashed border-line px-6 py-12 text-center">
            <p className="font-display text-[24px] text-ink">Nothing here yet</p>
            <p className="mt-1 text-ink-2">Add the first document, or ask Claude to add what it learns. Everything comes back with its source.</p>
          </div>
        ) : (
          <>
          {(view.staleCount > 0 || view.onlyStale) && (
            <nav aria-label="Filter" className="mt-6 flex gap-1 text-[13px]">
              <Link href={base} aria-current={!view.onlyStale ? "page" : undefined} className="press rounded-full px-3 py-1 text-ink-2 hover:text-ink aria-[current]:bg-ink aria-[current]:text-bg">
                All
              </Link>
              <Link
                href={`${base}?show=stale`}
                aria-current={view.onlyStale ? "page" : undefined}
                className="press rounded-full px-3 py-1 text-ink-2 hover:text-ink aria-[current]:bg-ink aria-[current]:text-bg"
              >
                May be out of date ({view.staleCount})
              </Link>
            </nav>
          )}
          <ul className="mt-3 divide-y divide-line rounded-2xl border border-line" aria-label={view.onlyStale ? "Knowledge that may be out of date" : "All knowledge"}>
            {view.items.map((i) => (
              <li key={i.id}>
                <Link href={`${base}/${i.id}`} className="press flex flex-col gap-1 px-4 py-3 hover:bg-subtle sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
                  <span className="min-w-0">
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className={`truncate font-medium ${i.replacedBy ? "text-ink-3" : "text-ink"}`}>{i.title}</span>
                      {i.replacedBy ? <Badge muted>Replaced</Badge> : i.staleWhy && <Badge>May be out of date</Badge>}
                    </span>
                    <span className="block truncate text-[12px] text-ink-3">
                      {i.kind === "note" ? "Note" : "Document"} · {VISIBILITY_LABELS[i.visibility]}
                      {i.origin && ` · from ${i.origin}`}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-[12px] text-ink-3">
                    v{i.version} · {timeAgo(i.updatedAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          </>
        )}
      </div>
    </div>
  );
}

function Badge({ children, muted }: { children: React.ReactNode; muted?: boolean }) {
  return (
    <span
      className={`mr-1.5 inline-block shrink-0 rounded-full px-2 py-px text-[11px] font-medium ${muted ? "bg-subtle text-ink-3" : "bg-danger-soft text-danger"}`}
    >
      {children}
    </span>
  );
}
