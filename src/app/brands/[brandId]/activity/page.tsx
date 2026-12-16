import Link from "next/link";
import { notFound } from "next/navigation";
import { ActivityRow } from "@/components/workspace/activity-row";
import { dayLabel } from "@/components/workspace/format";
import { requirePrincipal } from "@/lib/session";
import { activityView, memberCtx, type ActivityItem } from "@/lib/surfaces";

export default async function ActivityPage({ params, searchParams }: PageProps<"/brands/[brandId]/activity">) {
  const { brandId } = await params;
  const all = (await searchParams).all === "1";
  const { userId } = await requirePrincipal(`/brands/${brandId}/activity`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const items = await activityView(ctx, { all });

  const days: { label: string; items: ActivityItem[] }[] = [];
  for (const i of items ?? []) {
    const label = dayLabel(i.at);
    if (days.at(-1)?.label !== label) days.push({ label, items: [] });
    days.at(-1)!.items.push(i);
  }

  const tab = (on: boolean) =>
    `press rounded-full px-3 py-1 text-[13px] ${on ? "bg-ink text-bg hover:text-bg" : "text-ink-2 hover:bg-subtle hover:text-ink"}`;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">Activity</h1>
        <p className="mt-2 max-w-[520px] text-ink-2">Everything that changed in this brand, who did it, and for whom. It updates as it happens.</p>

        {items === null ? (
          <p className="mt-8 rounded-xl bg-subtle px-4 py-3 text-ink-2">Only owners and admins can see the activity log.</p>
        ) : (
          <>
            <nav className="mt-6 flex gap-1" aria-label="Filter">
              <Link href={`/brands/${brandId}/activity`} aria-current={!all ? "page" : undefined} className={tab(!all)}>
                Changes
              </Link>
              <Link href={`/brands/${brandId}/activity?all=1`} aria-current={all ? "page" : undefined} className={tab(all)}>
                Everything
              </Link>
            </nav>

            {days.length === 0 && <p className="mt-8 text-ink-3">Nothing yet.</p>}
            {days.map((d) => (
              <section key={d.label} className="mt-8" aria-label={d.label}>
                <h2 className="text-[12px] font-medium text-ink-3">{d.label}</h2>
                <ol className="mt-2 divide-y divide-line">
                  {d.items.map((i) => (
                    <ActivityRow key={i.id} i={i} />
                  ))}
                </ol>
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
