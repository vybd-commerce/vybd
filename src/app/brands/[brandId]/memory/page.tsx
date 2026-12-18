import Link from "next/link";
import { notFound } from "next/navigation";
import { timeAgo } from "@/components/workspace/format";
import { NewNote, NoteActions } from "@/components/workspace/personal";
import { roleCan } from "@/lib/identity";
import { requirePrincipal } from "@/lib/session";
import { memberCtx, memoryView } from "@/lib/surfaces";

export default async function MemoryPage({ params, searchParams }: PageProps<"/brands/[brandId]/memory">) {
  const { brandId } = await params;
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : "";
  const page = Number(typeof sp.page === "string" ? sp.page : 1) || 1;
  const { userId } = await requirePrincipal(`/brands/${brandId}/memory`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await memoryView(ctx, { query: q, page });
  const base = `/brands/${brandId}/memory`;
  const canChooseRestricted = roleCan(ctx.role, "view_restricted");

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">My memory</h1>
          <span className="font-mono text-[12px] text-ink-3">
            {view.total} note{view.total === 1 ? "" : "s"}
          </span>
        </div>
        <p className="mt-2 max-w-[560px] text-ink-2">
          Your private notes in this brand. Only you and your own Claude can read them; nobody else on the team can, the owner included. To give the team a note, share it with the brand.
        </p>

        <div className="mt-8">
          <NewNote brandId={brandId} />
        </div>

        <form action={base} role="search" className="mt-8 flex gap-2">
          <label htmlFor="mq" className="sr-only">
            Search my notes
          </label>
          <input
            id="mq"
            name="q"
            type="search"
            defaultValue={view.query}
            placeholder="Search my notes"
            className="h-10 min-w-0 flex-1 rounded-full border border-line bg-bg px-4 text-[15px] text-body outline-none focus:border-ink-3"
          />
          <button className="press h-10 shrink-0 rounded-full border border-line px-4 font-medium text-ink hover:border-ink-3">Search</button>
        </form>

        <section className="mt-6" aria-labelledby="notes-h">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="notes-h" className="text-[13px] font-medium text-ink-3">
              {view.query ? (view.total ? `${view.total} match${view.total === 1 ? "" : "es"} for “${view.query}”` : `Nothing matches “${view.query}”`) : "Newest first"}
            </h2>
            {view.query && (
              <Link href={base} className="text-[13px] text-ink-2 underline underline-offset-2 hover:text-ink">
                Clear
              </Link>
            )}
          </div>
          {view.notes.length === 0 && !view.query ? (
            <p className="mt-3 rounded-2xl border border-dashed border-line px-4 py-6 text-center text-[14px] text-ink-3">
              No notes yet. Save one above, or ask your Claude to remember something.
            </p>
          ) : (
            <ul className="mt-2 divide-y divide-line rounded-2xl border border-line empty:hidden">
              {view.notes.map((n) => (
                <li key={n.id} className="px-4 py-3">
                  {n.title && <p className="text-[15px] font-medium text-ink">{n.title}</p>}
                  <p className="whitespace-pre-wrap break-words text-[15px] text-body">{n.text}</p>
                  <p className="mt-1 text-[13px] text-ink-3">
                    {n.savedBy === "person" ? "Saved by you" : "Saved by your AI"} {timeAgo(n.createdAt)}
                    {n.updatedAt.getTime() - n.createdAt.getTime() > 1000 ? ` · edited ${timeAgo(n.updatedAt)}` : ""}
                    {n.sharedAs && (
                      <>
                        {" · "}
                        <Link href={`/brands/${brandId}/knowledge/${n.sharedAs.id}`} className="underline underline-offset-2 hover:text-ink">
                          Shared with the brand{n.sharedAs.title ? ` as “${n.sharedAs.title}”` : ""}
                        </Link>
                      </>
                    )}
                    {n.shareWaiting && " · Waiting for the owner to share it"}
                  </p>
                  <NoteActions brandId={brandId} note={{ id: n.id, title: n.title, text: n.text }} canShare={!n.sharedAs && !n.shareWaiting} canChooseRestricted={canChooseRestricted} isOwner={ctx.role === "owner"} />
                </li>
              ))}
            </ul>
          )}
          {view.pages > 1 && (
            <nav className="mt-4 flex items-center justify-between text-[14px]" aria-label="Pages">
              {view.page > 1 ? (
                <Link href={`${base}?${new URLSearchParams({ ...(view.query ? { q: view.query } : {}), page: String(view.page - 1) })}`} className="text-ink-2 underline underline-offset-2 hover:text-ink">
                  Newer
                </Link>
              ) : (
                <span />
              )}
              <span className="text-ink-3">
                Page {view.page} of {view.pages}
              </span>
              {view.page < view.pages ? (
                <Link href={`${base}?${new URLSearchParams({ ...(view.query ? { q: view.query } : {}), page: String(view.page + 1) })}`} className="text-ink-2 underline underline-offset-2 hover:text-ink">
                  Older
                </Link>
              ) : (
                <span />
              )}
            </nav>
          )}
        </section>
      </div>
    </div>
  );
}
