import { DBOS } from "@dbos-inc/dbos-sdk";
import { expireDueApprovals } from "@/lib/policy";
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
   * Every minute: expire approvals past 72 hours, then resume any run whose approvals are all decided but
   * that didn't resume (expired ones, or a lost resume). The resume key is per pause, so this is safe to repeat.
   */
  const sweep = DBOS.registerWorkflow(
    async () => {
      await DBOS.runStep(() => expireDueApprovals(new Date()).then((r) => r.length), { name: "expire" });
      const ready = await DBOS.runStep(() => runtime.readyToResume(), { name: "ready" });
      for (const r of ready) {
        await DBOS.startWorkflow(resumeRun, { workflowID: r.key, queueName: RUN_QUEUE })({ runId: r.runId, brandId: r.brandId, principalId: r.principalId });
      }
    },
    { name: "approvalSweep" },
  );

  return { agentRun, resumeRun, sweep };
}
