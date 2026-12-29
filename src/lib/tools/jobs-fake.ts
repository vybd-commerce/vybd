import { randomUUID } from "node:crypto";
import type { Ctx, JobService, JobStatus } from "@/lib/contracts";
import { InvalidStateError, NotFoundError } from "@/lib/core";
import { JOB_TRANSITIONS, JOB_TYPES } from "@/lib/jobs";

/**
 * M5 jobs fake (P0-17): fixed-price jobs in memory, kept apart per brand, with the job state machine Phase 1
 * keeps. Approving a job is an Action through evaluate() (paid_job always asks); this fake only moves states.
 */

export { JOB_TYPES, JOB_TRANSITIONS };

export interface FakeJobs extends JobService {
  /** Moves a job along the state machine; an operator or the approval does this in Phase 1. */
  advance(jobId: string, to: JobStatus, ctx: Ctx): Promise<JobStatus>;
}

export function createFakeJobs(): FakeJobs {
  const jobs = new Map<string, { brandId: string; type: string; spec: Record<string, unknown>; status: JobStatus }>();
  const get = (jobId: string, ctx: Ctx) => {
    const job = jobs.get(jobId);
    if (!job || job.brandId !== ctx.brandId) throw new NotFoundError("Job not found");
    return job;
  };

  return {
    async quote(type, spec, ctx) {
      const price = JOB_TYPES[type];
      if (!price) throw new NotFoundError(`No job type "${type}". Known: ${Object.keys(JOB_TYPES).join(", ")}`);
      const jobId = randomUUID();
      jobs.set(jobId, { brandId: ctx.brandId, type, spec, status: "quoted" });
      return { jobId, priceCents: price.priceCents, etaDays: price.etaDays };
    },
    async status(jobId, ctx) {
      return get(jobId, ctx).status;
    },
    async advance(jobId, to, ctx) {
      const job = get(jobId, ctx);
      if (!JOB_TRANSITIONS[job.status].includes(to)) throw new InvalidStateError(`A ${job.status} job can't become ${to}`);
      job.status = to;
      return to;
    },
  };
}
