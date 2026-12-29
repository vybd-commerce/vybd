import Link from "next/link";
import { notFound } from "next/navigation";
import { quoteJobAction } from "@/app/brands/jobs-actions";
import { withBrand } from "@/lib/core";
import { JOB_TYPES, listJobs } from "@/lib/jobs";
import { requirePrincipal } from "@/lib/session";
import { memberCtx } from "@/lib/surfaces";
import { jobStatusLabel, money } from "./labels";

export default async function JobsPage({ params, searchParams }: PageProps<"/brands/[brandId]/jobs">) {
  const { brandId } = await params;
  const { notice } = await searchParams;
  const { userId } = await requirePrincipal(`/brands/${brandId}/jobs`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const jobs = await withBrand({ brandId, userId }, (tx) => listJobs(tx, brandId));

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">Jobs</h1>
        <p className="mt-2 max-w-[560px] text-ink-2">
          Work a Vybd operator does for the brand, at a fixed price. Anyone on the team can ask for a quote; the owner approves and pays.
        </p>
        {typeof notice === "string" && <p className="mt-4 rounded-lg bg-subtle px-3 py-2 text-[14px] text-ink">{notice}</p>}

        <form action={quoteJobAction} className="mt-6 space-y-3 rounded-2xl border border-line p-5">
          <input type="hidden" name="brandId" value={brandId} />
          <label className="block">
            <span className="mb-1.5 block text-[13px] text-ink-2">What do you need?</span>
            <select name="type" className="h-11 w-full rounded-lg border border-line bg-bg px-3 text-[15px] outline-none focus:border-focus">
              {Object.entries(JOB_TYPES).map(([key, t]) => (
                <option key={key} value={key}>
                  {t.title}: {money(t.priceCents)}, about {t.etaDays} days
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[13px] text-ink-2">Details for the operator</span>
            <textarea
              name="details"
              required
              maxLength={4000}
              rows={4}
              placeholder="The product, quantities, target price, anything to avoid."
              className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-[15px] outline-none focus:border-focus"
            />
          </label>
          <button className="press h-10 rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover">Get a quote</button>
        </form>

        {jobs.length === 0 ? (
          <p className="mt-8 text-ink-2">No jobs yet.</p>
        ) : (
          <ul className="mt-8 divide-y divide-line border-y border-line">
            {jobs.map((j) => (
              <li key={j.jobId} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-3">
                <Link href={`/brands/${brandId}/jobs/${j.jobId}`} className="font-medium text-ink hover:underline">
                  {j.title}
                </Link>
                <span className="text-[13px] text-ink-3">{jobStatusLabel(j)}</span>
                <span className="ml-auto font-mono text-[13px] text-ink-2">{money(j.priceCents)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
