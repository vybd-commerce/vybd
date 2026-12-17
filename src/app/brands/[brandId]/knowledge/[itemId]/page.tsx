import Link from "next/link";
import { notFound } from "next/navigation";
import { timeAgo } from "@/components/workspace/format";
import { ConfirmKnowledge, DeleteKnowledge, KnowledgeEditor } from "@/components/workspace/knowledge";
import { requirePrincipal } from "@/lib/session";
import { knowledgeItemView, memberCtx, VISIBILITY_LABELS } from "@/lib/surfaces";

const fileSize = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);

export default async function KnowledgeItemPage({ params, searchParams }: PageProps<"/brands/[brandId]/knowledge/[itemId]">) {
  const { brandId, itemId } = await params;
  const sp = await searchParams;
  const asked = typeof sp.v === "string" && /^\d+$/.test(sp.v) ? Number(sp.v) : undefined;
  const { userId } = await requirePrincipal(`/brands/${brandId}/knowledge/${itemId}`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await knowledgeItemView(ctx, itemId, asked);
  if (!view) notFound();
  const { item } = view;
  const old = item.shownVersion !== item.version;
  const base = `/brands/${brandId}/knowledge`;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 pt-8 md:px-8 md:pt-12">
        <Link href={base} className="text-[13px] text-ink-2 hover:text-ink">
          ← Knowledge
        </Link>
        <div className="mt-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h1 className="font-display text-[30px] leading-[1.15] tracking-[-0.015em] text-ink">{item.title}</h1>
          <span className="font-mono text-[12px] text-ink-3">
            v{item.shownVersion}
            {!old && ` · updated ${timeAgo(item.updatedAt)}`}
          </span>
        </div>
        <p className="mt-2 text-[14px] text-ink-2">
          {item.kind === "note" ? "Note" : "Document"} · {VISIBILITY_LABELS[item.visibility]}
          {item.origin && ` · from ${item.origin}`}
        </p>
        {item.file && (
          <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line px-3 py-2 text-[14px]">
            <span className="text-ink">Made from {item.file.name}</span>
            <span className="text-[13px] text-ink-3">{fileSize(item.file.size)}</span>
            <a href={`${base}/files/${item.file.id}`} download className="ml-auto font-medium text-ink underline underline-offset-2">
              Download original
            </a>
          </p>
        )}

        {!old && item.replacement && (
          <p className="mt-4 rounded-lg border border-line bg-subtle px-3 py-2 text-[14px] text-ink">
            Replaced by{" "}
            {item.replacement.title === "a newer item" ? (
              "a newer item"
            ) : (
              <Link href={`${base}/${item.replacement.id}`} className="font-medium underline underline-offset-2">
                {item.replacement.title}
              </Link>
            )}
            . It&rsquo;s kept for the record, but search and connected AI apps no longer use it.
          </p>
        )}
        {!old && !item.replacement && item.staleWhy && (
          <div className="mt-4 flex flex-col gap-3 rounded-lg border border-danger/30 bg-danger-soft px-3 py-3 sm:flex-row sm:items-center sm:justify-between" role="status">
            <p className="text-[14px] text-ink">
              <span className="font-medium">May be out of date.</span> {item.staleWhy}. Answers that use it say so. If it still holds, mark it; if not, edit or replace it.
            </p>
            <ConfirmKnowledge brandId={brandId} itemId={item.id} version={item.version} appliesDirectly={view.appliesDirectly} />
          </div>
        )}
        {item.replaces.length > 0 && (
          <p className="mt-3 text-[14px] text-ink-2">
            Replaces{" "}
            {item.replaces.map((r, n) => (
              <span key={r.id}>
                {n > 0 && ", "}
                <Link href={`${base}/${r.id}`} className="underline underline-offset-2 hover:text-ink">
                  {r.title}
                </Link>
              </span>
            ))}
            .
          </p>
        )}

        {old ? (
          <>
            <p className="mt-6 rounded-lg bg-subtle px-3 py-2 text-[14px] text-ink">
              You&rsquo;re reading version {item.shownVersion}. The current one is version {item.version}.{" "}
              <Link href={`${base}/${item.id}`} className="underline underline-offset-2">
                Go to the current version
              </Link>
            </p>
            <div className="mt-6 whitespace-pre-line rounded-2xl border border-line p-5 text-[15px] leading-7 text-body">{item.text}</div>
          </>
        ) : (
          <KnowledgeEditor
            brandId={brandId}
            itemId={item.id}
            version={item.version}
            title={item.title}
            text={item.text}
            origin={item.origin}
            visibility={item.visibility}
            checkBy={item.checkBy}
            replacedBy={item.replacedBy}
            choices={view.replaceChoices}
            appliesDirectly={view.appliesDirectly}
            canChooseRestricted={view.canChooseRestricted}
          />
        )}

        <section className="mt-10" aria-labelledby="history">
          <h2 id="history" className="text-[13px] font-medium text-ink-3">
            Version history
          </h2>
          <ol className="mt-2 divide-y divide-line rounded-xl border border-line">
            {view.versions.map((v) => (
              <li key={v.version} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-4 py-2.5 text-[14px]">
                <Link
                  href={v.version === item.version ? `${base}/${item.id}` : `${base}/${item.id}?v=${v.version}`}
                  aria-current={v.version === item.shownVersion ? "true" : undefined}
                  className="text-ink hover:underline aria-[current]:font-semibold"
                >
                  Version {v.version}
                  {v.version === item.version && " (current)"}
                </Link>
                <span className="text-[13px] text-ink-3">
                  {v.authorName}, {timeAgo(v.createdAt)}
                </span>
              </li>
            ))}
          </ol>
        </section>

        {!old && (
          <section className="mb-12 mt-10 border-t border-line pt-6" aria-label="Delete">
            <DeleteKnowledge brandId={brandId} itemId={item.id} version={item.version} appliesDirectly={view.appliesDirectly} />
          </section>
        )}
      </div>
    </div>
  );
}
