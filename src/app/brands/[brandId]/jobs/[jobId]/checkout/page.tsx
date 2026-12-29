import { notFound } from "next/navigation";
import { testPayAction } from "@/app/brands/jobs-actions";
import { withBrand } from "@/lib/core";
import { devCheckoutAllowed, getJob } from "@/lib/jobs";
import { requirePrincipal } from "@/lib/session";
import { memberCtx } from "@/lib/surfaces";
import { money } from "../../labels";

/** The local test checkout: only without Stripe keys, never in production. No money moves. */
export default async function TestCheckout({ params }: PageProps<"/brands/[brandId]/jobs/[jobId]/checkout">) {
  const { brandId, jobId } = await params;
  if (!devCheckoutAllowed()) notFound();
  const { userId } = await requirePrincipal(`/brands/${brandId}/jobs/${jobId}/checkout`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx || ctx.role !== "owner") notFound();
  const job = await withBrand({ brandId, userId }, (tx) => getJob(tx, jobId)).catch(() => null);
  if (!job?.awaitingPayment) notFound();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[480px] px-4 py-12">
        <p className="rounded-lg bg-subtle px-3 py-2 text-[13px] text-ink-2">Test checkout: Stripe isn&rsquo;t set up here, so no money moves.</p>
        <h1 className="mt-6 font-display text-[28px] text-ink">{job.title}</h1>
        <p className="mt-2 text-ink-2">{money(job.priceCents)}</p>
        <form action={testPayAction} className="mt-6">
          <input type="hidden" name="brandId" value={brandId} />
          <input type="hidden" name="jobId" value={jobId} />
          <button className="press h-11 w-full rounded-full bg-accent font-medium text-accent-ink hover:bg-accent-hover">Pay {money(job.priceCents)} (test)</button>
        </form>
      </div>
    </div>
  );
}
