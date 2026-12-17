import Link from "next/link";
import { notFound } from "next/navigation";
import { timeAgo } from "@/components/workspace/format";
import { draftOf } from "@/components/workspace/product-draft";
import { DeleteProduct, ProductEditor } from "@/components/workspace/products";
import { requirePrincipal } from "@/lib/session";
import { memberCtx, productView } from "@/lib/surfaces";

export default async function ProductPage({ params, searchParams }: PageProps<"/brands/[brandId]/products/[productId]">) {
  const { brandId, productId } = await params;
  const sp = await searchParams;
  const { userId } = await requirePrincipal(`/brands/${brandId}/products/${productId}`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await productView(ctx, productId);
  if (!view) notFound();
  const { product: p } = view;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 pt-8 md:px-8 md:pt-12">
        <Link href={`/brands/${brandId}/products`} className="text-[13px] text-ink-2 hover:text-ink">
          ← Products
        </Link>
        <div className="mt-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h1 className="font-display text-[30px] leading-[1.15] tracking-[-0.015em] text-ink">{p.title}</h1>
          <span className="font-mono text-[12px] text-ink-3">
            v{p.version} · updated {timeAgo(p.updatedAt)}
          </span>
        </div>
        <p className="mt-2 text-[14px] text-ink-2">
          <span className="font-mono text-[13px]">/{p.handle}</span>
          {p.status !== "active" && ` · ${p.status}`}
          {p.source !== "manual" && ` · from ${p.source}`}
        </p>
        {sp.added === "1" && p.version === 1 && <p className="mt-4 rounded-lg bg-subtle px-3 py-2 text-[14px] text-ink">Added. Agents can look it up now.</p>}

        <ProductEditor key={p.version} brandId={brandId} productId={p.id} version={p.version} draft={draftOf(p)} appliesDirectly={view.appliesDirectly}
          seesCost={view.seesCost}
          supplierChoices={view.supplierChoices}
          brandSuppliersHref={`/brands/${brandId}/suppliers/new`}
        />

        <section className="mt-10" aria-labelledby="history">
          <h2 id="history" className="text-[13px] font-medium text-ink-3">
            Version history
          </h2>
          <ol className="mt-2 divide-y divide-line rounded-xl border border-line">
            {view.versions.map((v) => (
              <li key={v.version} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-4 py-2.5 text-[14px]">
                <span className="text-ink">
                  Version {v.version}
                  {v.version === p.version && " (current)"}
                </span>
                <span className="text-[13px] text-ink-3">
                  {v.authorName ?? "Someone"}, {timeAgo(v.createdAt)}
                </span>
              </li>
            ))}
          </ol>
        </section>

        <section className="mb-12 mt-10 border-t border-line pt-6" aria-label="Delete">
          <DeleteProduct brandId={brandId} productId={p.id} version={p.version} appliesDirectly={view.appliesDirectly} />
        </section>
      </div>
    </div>
  );
}
