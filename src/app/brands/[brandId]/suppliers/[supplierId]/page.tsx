import Link from "next/link";
import { notFound } from "next/navigation";
import { timeAgo } from "@/components/workspace/format";
import { DeleteSupplier, SupplierEditor } from "@/components/workspace/suppliers";
import { requirePrincipal } from "@/lib/session";
import { memberCtx, supplierView } from "@/lib/surfaces";

export default async function SupplierPage({ params, searchParams }: PageProps<"/brands/[brandId]/suppliers/[supplierId]">) {
  const { brandId, supplierId } = await params;
  const sp = await searchParams;
  const { userId } = await requirePrincipal(`/brands/${brandId}/suppliers/${supplierId}`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await supplierView(ctx, supplierId);
  if (!view) notFound();
  const { supplier: s } = view;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 pt-8 md:px-8 md:pt-12">
        <Link href={`/brands/${brandId}/suppliers`} className="text-[13px] text-ink-2 hover:text-ink">
          ← Suppliers
        </Link>
        <div className="mt-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h1 className="font-display text-[30px] leading-[1.15] tracking-[-0.015em] text-ink">{s.name}</h1>
          <span className="font-mono text-[12px] text-ink-3">
            v{s.version} · updated {timeAgo(s.updatedAt)}
          </span>
        </div>
        {sp.added === "1" && s.version === 1 && <p className="mt-4 rounded-lg bg-subtle px-3 py-2 text-[14px] text-ink">Added. Link it to products on each product&rsquo;s page.</p>}

        <section className="mt-6" aria-labelledby="supplies">
          <h2 id="supplies" className="text-[16px] font-semibold text-ink">
            Supplies
          </h2>
          {s.supplies.length === 0 ? (
            <p className="mt-1 text-[14px] text-ink-3">
              Not linked to any product yet. Open a product on the{" "}
              <Link href={`/brands/${brandId}/products`} className="underline underline-offset-2 hover:text-ink">
                Products
              </Link>{" "}
              page and add this supplier to its variants.
            </p>
          ) : (
            <div className="mt-2 overflow-x-auto rounded-xl border border-line">
              <table className="w-full min-w-[480px] text-left text-[13px]">
                <thead className="text-ink-3">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">Product</th>
                    <th scope="col" className="px-2 py-2 font-medium">Our SKU</th>
                    <th scope="col" className="px-2 py-2 font-medium">Their code</th>
                    <th scope="col" className="px-4 py-2 text-right font-medium">Unit cost ({s.currency})</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-ink">
                  {s.supplies.map((v, n) => (
                    <tr key={n}>
                      <td className="px-4 py-2">
                        <Link href={`/brands/${brandId}/products/${v.productId}`} className="hover:underline">
                          {v.productTitle}
                          {v.variantTitle !== "Default" && <span className="text-ink-2"> · {v.variantTitle}</span>}
                        </Link>
                        {!v.main && <span className="ml-1.5 text-[12px] text-ink-3">(backup)</span>}
                      </td>
                      <td className="px-2 py-2 font-mono text-[12px] text-ink-2">{v.sku ?? "–"}</td>
                      <td className="px-2 py-2 font-mono text-[12px] text-ink-2">{v.supplierSku ?? "–"}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{v.unitCost ?? "–"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <SupplierEditor brandId={brandId} supplierId={s.id} version={s.version} draft={s} appliesDirectly={view.appliesDirectly} />

        <section className="mb-12 mt-10 border-t border-line pt-6" aria-label="Delete">
          <DeleteSupplier brandId={brandId} supplierId={s.id} version={s.version} links={s.supplies.length} appliesDirectly={view.appliesDirectly} />
        </section>
      </div>
    </div>
  );
}
