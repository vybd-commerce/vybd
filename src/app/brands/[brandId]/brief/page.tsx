import { notFound } from "next/navigation";
import { BriefEditor } from "@/components/workspace/brief-editor";
import { timeAgo } from "@/components/workspace/format";
import { requirePrincipal } from "@/lib/session";
import { briefEditView, memberCtx } from "@/lib/surfaces";

export default async function BriefPage({ params }: PageProps<"/brands/[brandId]/brief">) {
  const { brandId } = await params;
  const { userId } = await requirePrincipal(`/brands/${brandId}/brief`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await briefEditView(ctx);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 pt-8 md:px-8 md:pt-12">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">Brand brief</h1>
          <span className="font-mono text-[12px] text-ink-3">
            v{view.version}
            {view.updatedAt && ` · updated ${timeAgo(view.updatedAt)}`}
          </span>
        </div>
        <p className="mt-2 max-w-[560px] text-ink-2">
          The facts everything else builds on. Every save is a new version, and Activity records who changed what.
          {!view.appliesDirectly && " Only the owner saves directly, so your changes go to them for approval."}
        </p>
        <BriefEditor brandId={brandId} version={view.version} fields={view.fields} appliesDirectly={view.appliesDirectly} />
      </div>
    </div>
  );
}
