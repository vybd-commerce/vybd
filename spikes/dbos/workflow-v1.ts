import { DBOS } from "@dbos-inc/dbos-sdk";
import { has, record } from "./effects";

/**
 * v1 of the approval workflow: propose → wait for approval (durable) → apply once.
 * The same shape agent runs will use when a tool call goes to "ask".
 */
async function approvalWorkflow(waitSeconds: number): Promise<string> {
  const id = DBOS.workflowID!;
  await DBOS.runStep(() => record(id, "proposed"), { name: "propose" });
  const decision = await DBOS.recv<string>("approval", { timeoutSeconds: waitSeconds });
  if (decision !== "approved") {
    await DBOS.runStep(() => record(id, decision ?? "expired"), { name: "close" });
    return decision ?? "expired";
  }
  await DBOS.runStep(
    async () => {
      await record(id, "apply_attempt");
      await record(id, "applied", { once: true });
      // Crash after the side effect but before DBOS records the step as done (first attempt only).
      if (process.env.SPIKE_CRASH_IN_APPLY === "1" && !(await has(id, "crashed"))) {
        await record(id, "crashed");
        process.kill(process.pid, "SIGKILL");
      }
    },
    { name: "apply" },
  );
  return "applied";
}

export const approval = DBOS.registerWorkflow(approvalWorkflow, { name: "approvalWorkflow" });
