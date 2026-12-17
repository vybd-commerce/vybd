import Link from "next/link";
import { notFound } from "next/navigation";
import { BeliefEditor } from "@/components/workspace/beliefs";
import { roleCan } from "@/lib/identity";
import { requirePrincipal } from "@/lib/session";
import { memberCtx } from "@/lib/surfaces";

export default async function NewBeliefPage({ params, searchParams }: PageProps<"/brands/[brandId]/beliefs/new">) {
  const { brandId } = await params;
  const sp = await searchParams;
  const kind = sp.kind === "voice" || sp.kind === "value" || sp.kind === "rule" ? sp.kind : "rule";
  const { userId } = await requirePrincipal(`/brands/${brandId}/beliefs/new`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const direct = roleCan(ctx.role, "edit_beliefs");
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[640px] px-4 py-8 md:px-8 md:py-12">
        <Link href={`/brands/${brandId}/beliefs`} className="text-[13px] text-ink-2 hover:text-ink">
          ← Beliefs
        </Link>
        <h1 className="mt-3 font-display text-[30px] leading-[1.15] tracking-[-0.015em] text-ink">{direct ? "Add a belief" : "Suggest a belief"}</h1>
        <BeliefEditor brandId={brandId} draft={{ kind, text: "", enforce: null }} appliesDirectly={direct} />
      </div>
    </div>
  );
}
