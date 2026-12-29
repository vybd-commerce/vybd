import type { JobStatus } from "@/lib/contracts";

/**
 * What a brand can order, at a fixed price (docs/pricing.md). Fulfilled by a Vybd operator for now; an ecosystem
 * job goes to vybd-work instead. ETAs are placeholders.
 */
export const JOB_TYPES: Readonly<Record<string, { title: string; deliverable: string; priceCents: number; etaDays: number }>> = {
  find_suppliers: {
    title: "Find suppliers",
    deliverable: "A shortlist of checked suppliers for your product, with prices, minimums and lead times",
    priceCents: 14_900,
    etaDays: 7,
  },
  supplier_visit: {
    title: "Supplier check with a factory visit",
    deliverable: "A visit report on one supplier: photos, what we saw, and the risks",
    priceCents: 39_900,
    etaDays: 14,
  },
};

/** Where a job may go next. Delivered work can go back for a revision; accepted, cancelled and failed are final. */
export const JOB_TRANSITIONS: Readonly<Record<JobStatus, readonly JobStatus[]>> = {
  draft: ["quoted", "cancelled"],
  quoted: ["approved", "cancelled"],
  approved: ["in_progress", "cancelled"],
  in_progress: ["delivered", "failed", "cancelled"],
  delivered: ["accepted", "in_progress"],
  accepted: [],
  cancelled: [],
  failed: ["in_progress"],
};

export function jobType(type: string) {
  const def = JOB_TYPES[type];
  if (!def) throw Object.assign(new Error(`No job type "${type}". Known: ${Object.keys(JOB_TYPES).join(", ")}`), { status: 404 });
  return def;
}

export const canTransition = (from: JobStatus, to: JobStatus) => JOB_TRANSITIONS[from].includes(to);

/** A job's title and deliverable: from the catalog, or, for Vybd Work jobs, as quoted from its template. */
export function describeJob(job: { type: string; spec?: Record<string, unknown> }) {
  if (job.type.startsWith("work:")) {
    const spec = job.spec ?? {};
    return { title: typeof spec.title === "string" ? spec.title : `Vybd Work: ${job.type.slice(5)}`, deliverable: typeof spec.deliverable === "string" ? spec.deliverable : "" };
  }
  const def = jobType(job.type);
  return { title: def.title, deliverable: def.deliverable };
}
