import { DBOS } from "@dbos-inc/dbos-sdk";
import { sweepStagedFiles } from "@/lib/knowledge";
import { sweepIdeas } from "@/lib/brainstorm";
import { sweepDrafts } from "@/lib/copy";
import { sweepInterviews } from "@/lib/interviews";
import { sweepPersonas } from "@/lib/personas";
import { postPendingWork } from "@/lib/jobs";
import { syncBrain } from "@/lib/brain";
import { sweepPricePlans } from "@/lib/pricing";
import { sweepResearchClaims } from "@/lib/research";
import { remindOwners } from "@/lib/policy";
import { WORKFLOWS, RUN_QUEUE, type Engine, type RunIds, type StepFn } from "@/lib/runtime";

/**
 * The DBOS workflows. Each is a thin shell over the engine: DBOS records every step, so after a crash or a
 * deploy a run continues from its last finished step. Inputs and step results are ids and status words only.
 */
export function registerWorkflows(engine: Engine, runtime: { readyToResume(): Promise<(RunIds & { key: string })[]> }) {
  const step: StepFn = (name, fn) => DBOS.runStep(fn, { name });

  const agentRun = DBOS.registerWorkflow((ids: RunIds) => engine.continueRun(ids, step), { name: WORKFLOWS.run });
  const resumeRun = DBOS.registerWorkflow((ids: RunIds) => engine.resume(ids, step), { name: WORKFLOWS.resume });

  /**
   * Every minute: remind owners of requests that have waited 72 hours (requests stay open), then resume any run
   * whose approvals are all decided but that didn't resume (a lost resume). The resume key is per pause, so
   * this is safe to repeat. Then remove uploads that never became knowledge (rejected, or adding them failed), and
   * private research claims nobody will use (never sent within 60 days, or not accepted 30 days ago).
   */
  const sweep = DBOS.registerWorkflow(
    async () => {
      await DBOS.runStep(() => remindOwners(new Date()).then((r) => r.length), { name: "remind" });
      const ready = await DBOS.runStep(() => runtime.readyToResume(), { name: "ready" });
      for (const r of ready) {
        await DBOS.startWorkflow(resumeRun, { workflowID: r.key, queueName: RUN_QUEUE })({ runId: r.runId, brandId: r.brandId, principalId: r.principalId });
      }
      await DBOS.runStep(() => sweepStagedFiles(new Date()).then((r) => r.length), { name: "staged-files" });
      await DBOS.runStep(() => sweepResearchClaims(new Date()).then((r) => r.length), { name: "research-claims" });
      // Ideas nobody shortlisted or shared, after 60 days.
      await DBOS.runStep(() => sweepIdeas(new Date()).then((r) => r.length), { name: "ideas" });
      // Unshared drafts untouched for 60 days.
      await DBOS.runStep(() => sweepDrafts(new Date()).then((r) => r.length), { name: "drafts" });
      // Unshared price plans untouched for 60 days.
      await DBOS.runStep(() => sweepPricePlans(new Date()).then((r) => r.length), { name: "price-plans" });
      // Unshared customer interviews untouched for 60 days.
      await DBOS.runStep(() => sweepInterviews(new Date()).then((r) => r.length), { name: "interviews" });
      // Paid Vybd Work jobs that didn't reach vybd-work yet (it was down when they were paid).
      await DBOS.runStep(() => postPendingWork(), { name: "post-work" });
      // Brand records the business's brain doesn't have yet (vybd-brain CONTRACT.md). Off without BRAIN_URL.
      await DBOS.runStep(() => syncBrain().then((r) => r.sent), { name: "brain-sync" });
      // Unshared personas untouched for 60 days.
      await DBOS.runStep(() => sweepPersonas(new Date()).then((r) => r.length), { name: "personas" });
    },
    { name: "approvalSweep" },
  );

  return { agentRun, resumeRun, sweep };
}
