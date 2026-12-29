import Link from "next/link";
import { notFound } from "next/navigation";
import { opsJob } from "@/lib/jobs";
import { requirePrincipal } from "@/lib/session";
import { opsJobAction } from "../actions";

export default async function OpsJob({ params, searchParams }: PageProps<"/ops/jobs/[jobId]">) {
  const { jobId } = await params;
  const { notice } = await searchParams;
  const { userId } = await requirePrincipal(`/ops/jobs/${jobId}`);
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) notFound();
  const job = await opsJob(userId, jobId).catch(() => null);
  if (!job) notFound();
  const field = "w-full rounded-lg border border-line bg-bg px-3 py-2 text-[14px] outline-none focus:border-focus";
  const button = "press h-9 rounded-full border border-line px-4 text-[13px] font-medium hover:bg-subtle";
  const form = (what: string, label: string, opts: { text?: string; links?: boolean } = {}) => (
    <form action={opsJobAction} className="space-y-2">
      <input type="hidden" name="jobId" value={jobId} />
      <input type="hidden" name="do" value={what} />
      {opts.text && <textarea name="text" required rows={3} maxLength={4000} placeholder={opts.text} className={field} />}
      {opts.links && <textarea name="links" rows={2} placeholder="Links (https://…), one per line" className={field} />}
      <button className={button}>{label}</button>
    </form>
  );
  return (
    <div className="max-w-[760px]">
      <Link href="/ops/jobs" className="text-[13px] text-ink-2 hover:text-ink">← Jobs</Link>
      <h1 className="mt-2 text-[24px] font-display font-normal tracking-[-0.015em]">{job.title}</h1>
      <p className="mt-1 text-ink-2">
        {job.status.replace("_", " ")} · ${job.priceCents / 100} · {job.operatorId ? (job.operatorId === userId ? "yours" : "another operator's") : "unclaimed"}
      </p>
      {typeof notice === "string" && <p className="mt-3 rounded-lg bg-subtle px-3 py-2 text-[14px]">{notice}</p>}
      <h2 className="mt-6 text-[13px] font-medium text-ink-3">Details from the brand</h2>
      <p className="mt-1 whitespace-pre-wrap">{job.details}</p>
      <div className="mt-6 space-y-5">
        {!job.operatorId && form("claim", "Take this job")}
        {job.status === "in_progress" && (
          <>
            {form("progress", "Post progress", { text: "What's happening, for the brand to see" })}
            {form("deliver", "Deliver", { text: "The result: what you found, in plain words", links: true })}
            {form("fail", "Stop the job", { text: "Why it can't be done (the brand sees this)" })}
          </>
        )}
        {job.status === "failed" && form("reopen", "Reopen")}
      </div>
      <h2 className="mt-8 text-[13px] font-medium text-ink-3">History</h2>
      <ul className="mt-1 space-y-1 text-[14px] text-ink-2">
        {job.history.map((h, i) => (
          <li key={i}>
            {String(h.at).slice(0, 16).replace("T", " ")} · {String(h.by)} · {h.kind === "status" ? `${String(h.from ?? "new")} → ${String(h.to)}` : String(h.kind)}
            {typeof h.note === "string" && `: ${h.note}`}
          </li>
        ))}
      </ul>
    </div>
  );
}
