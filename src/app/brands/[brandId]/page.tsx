import Link from "next/link";
import { notFound } from "next/navigation";
import { ActivityRow } from "@/components/workspace/activity-row";
import { BriefValue } from "@/components/workspace/chat-bits";
import { CopyButton } from "@/components/workspace/copy-button";
import { timeAgo } from "@/components/workspace/format";
import { requirePrincipal } from "@/lib/session";
import { brainView, memberCtx, type QualityCheck } from "@/lib/surfaces";

/** The brand's home: its brain. What it knows, how complete it is, what's waiting, and how AI apps reach it. */
export default async function BrainPage({ params }: PageProps<"/brands/[brandId]">) {
  const { brandId } = await params;
  const { userId } = await requirePrincipal(`/brands/${brandId}`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await brainView(ctx);
  const base = `/brands/${brandId}`;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[1040px] px-4 py-8 md:px-8 md:py-12">
        <p className="text-[13px] text-ink-3">{view.brand.stage.charAt(0).toUpperCase() + view.brand.stage.slice(1)} stage</p>
        <h1 className="mt-1 font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink md:text-[40px]">{view.brand.name}</h1>
        <p className="mt-2 max-w-[600px] text-ink-2">
          Everything your brand knows, in one place. Your team edits it here; AI apps you connect read it, and ask before they change anything.
        </p>

        {view.pendingCount > 0 && (
          <Link
            href={`${base}/approvals`}
            className="press arrive mt-6 flex items-center justify-between gap-3 rounded-xl border border-line bg-accent-soft px-4 py-3 text-ink hover:text-ink"
          >
            <span className="text-[14px]">
              <span className="font-medium">
                {view.pendingCount} change{view.pendingCount === 1 ? "" : "s"} waiting for approval.
              </span>{" "}
              <span className="text-ink-2">Nothing has changed until someone approves.</span>
            </span>
            <span className="shrink-0 text-[13px] font-medium">Review →</span>
          </Link>
        )}

        <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0 space-y-6">
            <Card
              title="Brand brief"
              meta={`v${view.brief.version}`}
              action={
                <Link href={`${base}/brief`} className="press rounded-full bg-ink px-3.5 py-1.5 text-[13px] font-medium text-bg hover:bg-[#25324d] hover:text-bg">
                  {view.canEditDirectly ? "Edit brief" : "Suggest changes"}
                </Link>
              }
            >
              {view.brief.updatedAt && (
                <p className="text-[13px] text-ink-3">
                  Last changed {timeAgo(view.brief.updatedAt)}
                  {view.brief.source && `, ${view.brief.source}`}
                  {view.brief.authorName && ` (${view.brief.authorName})`}.
                </p>
              )}
              <dl className="mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-2">
                {view.brief.fields.map((f) => (
                  <div key={f.key} className={f.key === "oneLiner" ? "sm:col-span-2" : ""}>
                    <dt className="text-[12px] font-medium text-ink-3">{f.label}</dt>
                    <BriefValue value={f.value} />
                  </div>
                ))}
              </dl>
            </Card>

            <Card
              title="Knowledge"
              meta={`${view.knowledge.total} item${view.knowledge.total === 1 ? "" : "s"}`}
              action={
                <Link href={`${base}/knowledge`} className="text-[13px] text-ink-2 hover:text-ink">
                  Browse and search →
                </Link>
              }
            >
              {view.knowledge.recent.length === 0 ? (
                <p className="text-[13px] text-ink-3">Nothing yet. Add documents and decisions, or let Claude add what it learns; each comes back with its source.</p>
              ) : (
                <ul className="-my-1 divide-y divide-line">
                  {view.knowledge.recent.map((k) => (
                    <li key={k.id}>
                      <Link href={`${base}/knowledge/${k.id}`} className="flex items-baseline justify-between gap-4 py-2 text-[14px] text-ink hover:underline">
                        <span className="min-w-0 truncate">{k.title}</span>
                        <span className="shrink-0 text-[12px] text-ink-3">{timeAgo(k.updatedAt)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card
              title="Voice, values and rules"
              meta="beliefs"
              action={
                <Link href={`${base}/beliefs`} className="text-[13px] text-ink-2 hover:text-ink">
                  {view.canEditDirectly ? "Edit" : "View and suggest"} →
                </Link>
              }
            >
              <p className="text-[13px] text-ink-3">How the brand speaks and what it won&rsquo;t do. Rules are enforced: changes that break one are refused, from anyone.</p>
              <div className="mt-4 grid gap-5 sm:grid-cols-3">
                <BeliefList title="Voice" items={view.beliefs.voice} />
                <BeliefList title="Values" items={view.beliefs.values} />
                <BeliefList title="Rules" items={view.beliefs.rules} />
              </div>
            </Card>
          </div>

          <div className="min-w-0 space-y-6">
            <Card title="Quality">
              <ul className="space-y-3">
                {view.checks.map((c) => (
                  <Check key={c.label} c={c} />
                ))}
              </ul>
            </Card>

            <Card title="Use it from Claude">
              <p className="text-[13px] text-ink-2">
                Add this as a custom connector in Claude (Settings → Connectors). Claude can then read the brand and propose changes, which wait in Approvals.
              </p>
              <div className="mt-3 flex items-center gap-2 rounded-lg border border-line bg-subtle py-1.5 pl-3 pr-1.5">
                <code className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink">{view.mcpUrl}</code>
                <CopyButton value={view.mcpUrl} />
              </div>
            </Card>

            {view.recent && (
              <Card
                title="Recent changes"
                action={
                  <Link href={`${base}/activity`} className="text-[13px] text-ink-2 hover:text-ink">
                    All activity →
                  </Link>
                }
              >
                {view.recent.length === 0 ? (
                  <p className="text-[13px] text-ink-3">Nothing yet.</p>
                ) : (
                  <ol className="-my-3 divide-y divide-line">
                    {view.recent.map((i) => (
                      <ActivityRow key={i.id} i={i} />
                    ))}
                  </ol>
                )}
              </Card>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Card({ title, meta, action, children }: { title: string; meta?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-bg p-5 shadow-[0_1px_3px_rgb(15_27_51/0.06)]" aria-label={title}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="flex items-baseline gap-2 text-[16px] font-semibold text-ink">
          {title}
          {meta && <span className="font-mono text-[12px] font-normal text-ink-3">{meta}</span>}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function BeliefList({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <h3 className="text-[12px] font-medium text-ink-3">{title}</h3>
      {items.length === 0 ? (
        <p className="mt-1 text-[14px] text-ink-3">None yet.</p>
      ) : (
        <ul className="mt-1 space-y-1.5 text-[14px] leading-6 text-body">
          {items.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Check({ c }: { c: QualityCheck }) {
  return (
    <li className="flex gap-2.5">
      <span
        aria-hidden
        className={`mt-[3px] flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${c.ok ? "bg-accent-soft text-accent-text" : "bg-danger-soft text-danger"}`}
      >
        {c.ok ? "✓" : "!"}
      </span>
      <div className="min-w-0 text-[14px]">
        <p className="text-ink">
          <span className="sr-only">{c.ok ? "OK: " : "Needs a look: "}</span>
          {c.href ? (
            <Link href={c.href} className="underline underline-offset-2 hover:text-ink-2">
              {c.label}
            </Link>
          ) : (
            c.label
          )}
        </p>
        {c.detail && <p className="text-[13px] text-ink-3">{c.detail}</p>}
      </div>
    </li>
  );
}
