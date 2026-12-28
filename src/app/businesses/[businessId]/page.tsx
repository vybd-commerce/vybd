import Link from "next/link";
import { notFound } from "next/navigation";
import { BusinessForm } from "@/components/workspace/business-form";
import { getBusiness } from "@/lib/identity";
import { requirePrincipal } from "@/lib/session";

/** One business: its brands, its team, and its link to the brain. */
export default async function BusinessPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { userId } = await requirePrincipal(`/businesses/${businessId}`);
  if (!/^[0-9a-f-]{36}$/i.test(businessId)) notFound();
  const biz = await getBusiness(userId, businessId);
  if (!biz) notFound();
  const canEdit = biz.role !== "member";
  return (
    <main className="h-full overflow-y-auto px-5 py-8 md:px-10">
      <div className="mx-auto max-w-3xl">
        <Link href="/businesses" className="text-[13px] text-ink-2 hover:text-ink">← Your businesses</Link>
        <h1 className="mt-2 text-2xl font-semibold [overflow-wrap:anywhere]">{biz.name}</h1>

        <section className="mt-8" aria-labelledby="brands-h">
          <div className="flex items-baseline justify-between gap-2">
            <h2 id="brands-h" className="text-lg font-semibold">Brands</h2>
            {canEdit && (
              <Link href={`/brands/new?business=${biz.id}`} className="text-[14px] text-ink-2 underline underline-offset-2 hover:text-ink">
                Add a brand
              </Link>
            )}
          </div>
          <ul className="mt-3 space-y-2">
            {biz.brands.map((b) => (
              <li key={b.id}>
                <Link href={`/brands/${b.id}`} className="font-medium text-ink hover:underline">{b.name}</Link>
                <span className="ml-2 text-[13px] text-ink-3">{b.stage}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-8" aria-labelledby="team-h">
          <h2 id="team-h" className="text-lg font-semibold">Team</h2>
          <ul className="mt-3 space-y-1 text-[15px]">
            {biz.team.map((m) => (
              <li key={m.userId} className="flex flex-wrap gap-2">
                <span className="[overflow-wrap:anywhere]">{m.name ?? m.email}</span>
                <span className="text-ink-3">{m.role}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-8" aria-labelledby="brain-h">
          <h2 id="brain-h" className="text-lg font-semibold">Brain</h2>
          <p className="mt-2 text-ink-2">
            {biz.brainSpaceId ? (
              <>Linked to <code className="rounded bg-subtle px-1.5 py-0.5 text-[13px]">{biz.brainSpaceId}</code>.</>
            ) : (
              "Not linked yet."
            )}
          </p>
          {canEdit && <BusinessForm id={biz.id} name={biz.name} brainSpaceId={biz.brainSpaceId} />}
        </section>
      </div>
    </main>
  );
}
