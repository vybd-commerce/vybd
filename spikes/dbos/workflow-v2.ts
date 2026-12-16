import { DBOS } from "@dbos-inc/dbos-sdk";
import { has, record } from "./effects";

/**
 * v2: the "next deploy". Adds a notify step after propose, guarded by DBOS.patch so runs that started on v1
 * replay the old path and new runs take the new one.
 */
async function approvalWorkflow(waitSeconds: number): Promise<string> {
  const id = DBOS.workflowID!;
  await DBOS.runStep(() => record(id, "proposed"), { name: "propose" });
  if (await DBOS.patch("notify-owner")) {
    await DBOS.runStep(() => record(id, "v2_notified"), { name: "notify" });
  }
  const decision = await DBOS.recv<string>("approval", { timeoutSeconds: waitSeconds });
  if (decision !== "approved") {
    await DBOS.runStep(() => record(id, decision ?? "expired"), { name: "close" });
    return decision ?? "expired";
  }
  await DBOS.runStep(
    async () => {
      await record(id, "apply_attempt");
      await record(id, "applied", { once: true });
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
