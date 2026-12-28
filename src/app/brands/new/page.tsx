import Link from "next/link";
import { CreateBrandForm } from "@/components/workspace/create-brand";
import { Wordmark } from "@/components/wordmark";
import { listBrands, listBusinesses } from "@/lib/identity";
import { requirePrincipal } from "@/lib/session";

export default async function NewBrandPage({ searchParams }: { searchParams: Promise<{ business?: string }> }) {
  const { userId } = await requirePrincipal("/brands/new");
  const [brands, businesses, { business }] = await Promise.all([listBrands(userId), listBusinesses(userId), searchParams]);
  const mine = businesses.filter((b) => b.role !== "member").map(({ id, name }) => ({ id, name }));
  return (
    <main className="flex min-h-full items-center justify-center bg-[radial-gradient(ellipse_at_top,var(--accent-soft),transparent_60%)] px-4 py-16">
      <div className="arrive w-full max-w-[400px]">
        <Wordmark />
        <h1 className="mt-10 font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">
          {brands.length ? "Start another brand" : "Let’s start your brand"}
        </h1>
        <p className="mt-2 text-ink-2">A working name is fine. You can change it later, and your agent helps you fill in the rest.</p>
        <CreateBrandForm businesses={mine} businessId={mine.some((b) => b.id === business) ? business : undefined} />
        {brands.length > 0 && (
          <Link href={`/brands/${brands[0].id}`} className="mt-6 inline-block text-[13px] text-ink-2">
            ← Back to {brands[0].name}
          </Link>
        )}
      </div>
    </main>
  );
}
