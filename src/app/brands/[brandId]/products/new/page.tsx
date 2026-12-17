import Link from "next/link";
import { notFound } from "next/navigation";
import { NEW_PRODUCT } from "@/components/workspace/product-draft";
import { ProductEditor } from "@/components/workspace/products";
import { roleCan } from "@/lib/identity";
import { requirePrincipal } from "@/lib/session";
import { memberCtx, supplierChoicesFor } from "@/lib/surfaces";

export default async function NewProductPage({ params }: PageProps<"/brands/[brandId]/products/new">) {
  const { brandId } = await params;
  const { userId } = await requirePrincipal(`/brands/${brandId}/products/new`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 pt-8 md:px-8 md:pt-12">
        <Link href={`/brands/${brandId}/products`} className="text-[13px] text-ink-2 hover:text-ink">
          ← Products
        </Link>
        <h1 className="mt-3 font-display text-[30px] leading-[1.15] tracking-[-0.015em] text-ink">Add a product</h1>
        <ProductEditor brandId={brandId} draft={NEW_PRODUCT} appliesDirectly={roleCan(ctx.role, "approve_action")} seesCost={roleCan(ctx.role, "view_restricted")}
          supplierChoices={await supplierChoicesFor(ctx)}
          brandSuppliersHref={`/brands/${brandId}/suppliers/new`}
        />
        <div className="h-12" />
      </div>
    </div>
  );
}
