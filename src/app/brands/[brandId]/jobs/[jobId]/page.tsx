import Link from "next/link";
import { notFound } from "next/navigation";
import { jobAction } from "@/app/brands/jobs-actions";
import { withBrand } from "@/lib/core";
import { getJob } from "@/lib/jobs";
import { requirePrincipal } from "@/lib/session";
import { memberCtx } from "@/lib/surfaces";
import { jobStatusLabel, money } from "../labels";

export default async function JobPage({ params, searchParams }: PageProps<"/brands/[brandId]/jobs/[jobId]">) {
  const { brandId, jobId } = await params;
  const { notice, paid } = await searchParams;
  const { userId } = await requirePrincipal(`/brands/${brandId}/jobs/${jobId}`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx || !/^[0-9a-f-]{36}$/i.test(jobId)) notFound();
  const job = await withBrand({ brandId, userId }, (tx) => getJob(tx, jobId)).catch(() => null);
  if (!job) notFound();
  const owner = ctx.role === "owner";
  const button = "press h-10 rounded-full px-5 font-medium";
  const hidden = (
    <>
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="jobId" value={jobId} />
    </>
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <Link href={`/brands/${brandId}/jobs`} className="text-[13px] text-ink-2 hover:text-ink">← Jobs</Link>
        <h1 className="mt-2 font-display text-[30px] leading-[1.1] tracking-[-0.015em] text-ink">{job.title}</h1>
        <p className="mt-2 text-ink-2">
          {jobStatusLabel(job)} · {money(job.priceCents)} · about {job.etaDays} days
        </p>
        {typeof notice === "string" && <p className="mt-4 rounded-lg bg-subtle px-3 py-2 text-[14px] text-ink">{notice}</p>}
        {paid === "1" && job.awaitingPayment && (
          <p className="mt-4 rounded-lg bg-subtle px-3 py-2 text-[14px] text-ink">Payment received. It can take a minute to show here.</p>
        )}

        <section className="mt-6">
          <h2 className="text-[13px] font-medium text-ink-3">What you get</h2>
          <p className="mt-1 text-ink">{job.deliverable}</p>
          <h2 className="mt-4 text-[13px] font-medium text-ink-3">Details</h2>
          <p className="mt-1 whitespace-pre-wrap text-ink">{job.details}</p>
        </section>

        <div className="mt-6 flex flex-wrap gap-2">
          {job.status === "quoted" && !job.awaitingPayment && (
            <form action={jobAction}>
              {hidden}
              <input type="hidden" name="do" value="approve" />
              <button className={`${button} bg-accent text-accent-ink hover:bg-accent-hover`}>{owner ? "Approve and pay" : "Ask the owner to approve"}</button>
            </form>
          )}
          {job.awaitingPayment && owner && (
            <a href={`/brands/${brandId}/jobs/${jobId}/pay`} className={`${button} inline-flex items-center bg-accent text-accent-ink hover:bg-accent-hover`}>
              Pay {money(job.priceCents)}
            </a>
          )}
          {job.status === "quoted" && (
            <form action={jobAction}>
              {hidden}
              <input type="hidden" name="do" value="cancel" />
              <button className={`${button} border border-line text-ink-2 hover:text-ink`}>Cancel</button>
            </form>
          )}
        </div>

        {job.result && (
          <section className="mt-8 rounded-2xl border border-line p-5">
            <h2 className="text-lg font-semibold">Result</h2>
            <p className="mt-2 whitespace-pre-wrap text-ink">{job.result.summary}</p>
            {job.result.links.length > 0 && (
              <ul className="mt-3 space-y-1 text-[14px]">
                {job.result.links.map((l) => (
                  <li key={l}>
                    <a href={l} rel="noreferrer noopener" target="_blank" className="underline underline-offset-2 [overflow-wrap:anywhere]">
                      {l}
                    </a>
                  </li>
                ))}
              </ul>
            )}
            {job.status === "delivered" && (
              <div className="mt-4 space-y-3">
                <form action={jobAction}>
                  {hidden}
                  <input type="hidden" name="do" value="accept" />
                  <button className={`${button} bg-accent text-accent-ink hover:bg-accent-hover`}>Accept</button>
                </form>
                <form action={jobAction} className="space-y-2">
                  {hidden}
                  <input type="hidden" name="do" value="revise" />
                  <textarea
                    name="changes"
                    required
                    maxLength={4000}
                    rows={3}
                    placeholder="What should the operator change?"
                    className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-[15px] outline-none focus:border-focus"
                  />
                  <button className={`${button} border border-line text-ink-2 hover:text-ink`}>Send back</button>
                </form>
              </div>
            )}
          </section>
        )}

        <section className="mt-8">
          <h2 className="text-lg font-semibold">History</h2>
          <ul className="mt-2 space-y-1 text-[14px] text-ink-2">
            {job.history.map((h, i) => (
              <li key={i}>
                <time dateTime={String(h.at)}>{new Date(String(h.at)).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })}</time>
                {" · "}
                {h.kind === "status" ? `${String(h.from ?? "new")} → ${String(h.to)}` : String(h.kind)}
                {typeof h.note === "string" && `: ${h.note}`}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
