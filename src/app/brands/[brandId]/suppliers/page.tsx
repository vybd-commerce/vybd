import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePrincipal } from "@/lib/session";
import { memberCtx, suppliersView } from "@/lib/surfaces";

export default async function SuppliersPage({ params, searchParams }: PageProps<"/brands/[brandId]/suppliers">) {
  const { brandId } = await params;
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : "";
  const { userId } = await requirePrincipal(`/brands/${brandId}/suppliers`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await suppliersView(ctx, q);
  const base = `/brands/${brandId}/suppliers`;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">Suppliers</h1>
          {view && (
            <span className="font-mono text-[12px] text-ink-3">
              {view.suppliers.length} supplier{view.suppliers.length === 1 ? "" : "s"}
            </span>
          )}
        </div>
        <p className="mt-2 max-w-[560px] text-ink-2">
          Who makes or sells the brand what: lead times, minimum orders and what each charges. Link them to products on each product&rsquo;s page. Only the owner and admins see
          this.
        </p>

        {!view ? (
          <div className="mt-8 rounded-2xl border border-dashed border-line px-6 py-10 text-center">
            <p className="text-ink">Supplier details are only shown to the owner and admins.</p>
            <Link href={`${base}/new`} className="mt-2 inline-block text-[14px] text-ink-2 underline underline-offset-2 hover:text-ink">
              Suggest a new supplier
            </Link>
          </div>
        ) : (
          <>
            {sp.deleted === "1" && <p className="mt-4 rounded-lg bg-subtle px-3 py-2 text-[14px] text-ink">Deleted.</p>}
            <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
              <form action={base} role="search" className="flex min-w-0 flex-1 gap-2">
                <label htmlFor="sq" className="sr-only">
                  Find suppliers
                </label>
                <input
                  id="sq"
                  name="q"
                  type="search"
                  defaultValue={view.query}
                  placeholder="Find by name, place or notes"
                  className="h-10 min-w-0 flex-1 rounded-full border border-line bg-bg px-4 text-[15px] text-body outline-none focus:border-ink-3"
                />
                <button className="press h-10 shrink-0 rounded-full border border-line px-4 font-medium text-ink hover:border-ink-3">Find</button>
              </form>
              <Link href={`${base}/new`} className="press flex h-10 shrink-0 items-center justify-center rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover">
                Add supplier
              </Link>
            </div>

            {view.suppliers.length === 0 ? (
              <div className="arrive mt-8 rounded-2xl border border-dashed border-line px-6 py-12 text-center">
                <p className="font-display text-[24px] text-ink">{view.query ? `No supplier matches “${view.query}”` : "No suppliers yet"}</p>
                <p className="mt-1 text-ink-2">{view.query ? "Try fewer words." : "Add the wick, wax or jar makers you buy from, then link them to products."}</p>
              </div>
            ) : (
              <ul className="mt-6 divide-y divide-line rounded-2xl border border-line" aria-label="Suppliers">
                {view.suppliers.map((s) => (
                  <li key={s.id}>
                    <Link href={`${base}/${s.id}`} className="press flex flex-col gap-1 px-4 py-3 hover:bg-subtle sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-ink">{s.name}</span>
                        <span className="block truncate text-[12px] text-ink-3">
                          {[s.location, s.leadTimeDays !== null && `${s.leadTimeDays}-day lead time`, s.minOrderQuantity !== null && `min. ${s.minOrderQuantity.toLocaleString("en-US")} units`]
                            .filter(Boolean)
                            .join(" · ") || "No terms recorded"}
                        </span>
                      </span>
                      <span className="shrink-0 text-[13px] text-ink-2">
                        {s.variantCount ? `Supplies ${s.variantCount} variant${s.variantCount === 1 ? "" : "s"}` : "Not linked to a product"}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}
