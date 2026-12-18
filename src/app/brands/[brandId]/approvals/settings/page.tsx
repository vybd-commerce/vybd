import Link from "next/link";
import { notFound } from "next/navigation";
import { timeAgo } from "@/components/workspace/format";
import { ResearchReviewersForm } from "@/components/workspace/research-reviewers";
import { SettingForm } from "@/components/workspace/settings";
import { requirePrincipal } from "@/lib/session";
import { approvalSettingsView, memberCtx } from "@/lib/surfaces";

export default async function ApprovalSettingsPage({ params }: PageProps<"/brands/[brandId]/approvals/settings">) {
  const { brandId } = await params;
  const { userId } = await requirePrincipal(`/brands/${brandId}/approvals/settings`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await approvalSettingsView(ctx);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <Link href={`/brands/${brandId}/approvals`} className="text-[13px] text-ink-2 hover:text-ink">
          ← Approvals
        </Link>
        <h1 className="mt-3 font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">What needs approval</h1>
        <p className="mt-2 max-w-[560px] text-ink-2">
          What agents and connected AI apps may do without asking. Whatever is set here, the brand&rsquo;s enforced rules still block anything that breaks them.{" "}
          {view.canEdit ? "Only you can change these settings; agents never can." : "Only the owner can change these settings."}
        </p>
        <div className="mt-8 space-y-3">
          {view.settings.map((s) => (
            <SettingForm
              key={`${s.actionClass}-${s.version}`}
              brandId={brandId}
              canEdit={view.canEdit}
              row={{
                actionClass: s.actionClass,
                name: s.rule.name,
                about: s.rule.about,
                modes: s.rule.modes,
                fixed: s.rule.fixed ?? null,
                limit: s.rule.limit ? { label: s.rule.limit.label, help: s.rule.limit.help, appliesTo: s.rule.limit.appliesTo, default: s.rule.limit.default ?? null } : null,
                mode: s.mode,
                value: s.limit,
                version: s.version,
                changed: s.changedAt ? `Changed ${timeAgo(s.changedAt)}${s.changedBy ? ` by ${s.changedBy}` : ""}` : null,
              }}
            />
          ))}
        </div>
        <div className="mt-8">
          <ResearchReviewersForm brandId={brandId} canEdit={view.canEdit} openAfterHours={view.research.openAfterHours} team={view.research.team} />
        </div>
      </div>
    </div>
  );
}
