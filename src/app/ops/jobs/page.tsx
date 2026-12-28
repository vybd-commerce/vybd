import Link from "next/link";
import { opsQueue } from "@/lib/jobs";
import { requirePrincipal } from "@/lib/session";

const OPEN = ["in_progress", "delivered", "failed"];

/** Every brand's jobs, for Vybd operators. Paid work first. */
export default async function OpsJobs({ searchParams }: PageProps<"/ops/jobs">) {
  const { userId } = await requirePrincipal("/ops/jobs");
  const { show = "open" } = await searchParams;
  const all = await opsQueue(userId);
  const rows = show === "all" ? all : all.filter((j) => OPEN.includes(j.status));
  return (
    <div>
      <h1 className="text-[24px] font-display font-normal tracking-[-0.015em]">Jobs</h1>
      <p className="mt-1 text-ink-2">Paid work waiting on an operator, and work sent back. Quotes and finished jobs are under All.</p>
      <nav className="mt-4 flex gap-1" aria-label="Filter jobs">
        {[
          { key: "open", label: "Open" },
          { key: "all", label: "All" },
        ].map((f) => (
          <Link
            key={f.key}
            href={`/ops/jobs?show=${f.key}`}
            aria-current={f.key === show ? "page" : undefined}
            className={`h-8 rounded-lg px-3 text-[13px] leading-8 font-medium ${f.key === show ? "bg-subtle" : "text-ink-2 hover:text-ink"}`}
          >
            {f.label}
          </Link>
        ))}
      </nav>
      {rows.length === 0 ? (
        <p className="mt-8 text-ink-2">Nothing waiting.</p>
      ) : (
        <ul className="mt-4 divide-y divide-line border-y border-line">
          {rows.map((j) => (
            <li key={j.id} className="flex flex-wrap items-baseline gap-x-3 py-2.5">
              <Link href={`/ops/jobs/${j.id}`} className="font-medium hover:underline">
                {j.title}
              </Link>
              <span className="text-[13px] text-ink-2">{j.brand_name}</span>
              <span className="text-[13px] text-ink-3">{j.status.replace("_", " ")}</span>
              <span className="text-[13px] text-ink-3">{j.operator_id ? (j.operator_id === userId ? "yours" : "taken") : "unclaimed"}</span>
              <span className="ml-auto font-mono text-[13px] text-ink-2">${j.price_cents / 100}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
