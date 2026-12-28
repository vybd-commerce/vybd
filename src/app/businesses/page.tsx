import Link from "next/link";
import { listBusinesses } from "@/lib/identity";
import { requirePrincipal } from "@/lib/session";

/** The businesses this person is on, each with its brands. */
export default async function BusinessesPage() {
  const { userId } = await requirePrincipal("/businesses");
  const businesses = await listBusinesses(userId);
  return (
    <main className="h-full overflow-y-auto px-5 py-8 md:px-10">
      <div className="mx-auto max-w-3xl">
        <Link href="/" className="text-[13px] text-ink-2 hover:text-ink">← Back to your brand</Link>
        <h1 className="mt-2 text-2xl font-semibold">Your businesses</h1>
        {businesses.length === 0 ? (
          <p className="mt-6 text-ink-2">
            You&rsquo;re not on a business yet. <Link href="/brands/new" className="font-medium text-ink underline underline-offset-2">Start a brand</Link> and it
            gets a business of its own.
          </p>
        ) : (
          <ul className="mt-6 space-y-3">
            {businesses.map((b) => (
              <li key={b.id} className="rounded-xl border border-line bg-bg p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <Link href={`/businesses/${b.id}`} className="font-medium text-ink hover:underline">{b.name}</Link>
                  <span className="text-[13px] text-ink-3">{b.role}</span>
                </div>
                <ul className="mt-2 flex flex-wrap gap-2 text-[14px]">
                  {b.brands.map((brand) => (
                    <li key={brand.id}>
                      <Link href={`/brands/${brand.id}`} className="rounded-full bg-subtle px-3 py-1 text-ink-2 hover:text-ink">{brand.name}</Link>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
