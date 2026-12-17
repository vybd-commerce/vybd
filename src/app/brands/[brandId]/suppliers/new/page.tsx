import Link from "next/link";
import { notFound } from "next/navigation";
import { SupplierEditor } from "@/components/workspace/suppliers";
import { roleCan } from "@/lib/identity";
import { requirePrincipal } from "@/lib/session";
import { memberCtx } from "@/lib/surfaces";

export default async function NewSupplierPage({ params }: PageProps<"/brands/[brandId]/suppliers/new">) {
  const { brandId } = await params;
  const { userId } = await requirePrincipal(`/brands/${brandId}/suppliers/new`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 pt-8 md:px-8 md:pt-12">
        <Link href={`/brands/${brandId}/suppliers`} className="text-[13px] text-ink-2 hover:text-ink">
          ← Suppliers
        </Link>
        <h1 className="mt-3 font-display text-[30px] leading-[1.15] tracking-[-0.015em] text-ink">Add a supplier</h1>
        <SupplierEditor
          brandId={brandId}
          draft={{ name: "", contact: null, website: null, location: null, leadTimeDays: null, minOrderQuantity: null, currency: "USD", notes: "" }}
          appliesDirectly={roleCan(ctx.role, "approve_action")}
        />
        <div className="h-12" />
      </div>
    </div>
  );
}
