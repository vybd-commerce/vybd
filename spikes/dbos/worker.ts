import { DBOS } from "@dbos-inc/dbos-sdk";

/**
 * One worker process ("a deploy"). Env:
 *   SPIKE_CODE=v1|v2         which workflow code this deploy runs
 *   SPIKE_VERSION=<string>   pinned applicationVersion; empty = DBOS default (hash of workflow code)
 *   SPIKE_START_ID=<id>      start a workflow with this id on launch
 *   SPIKE_WAIT_SECONDS=<n>   approval wait for the started workflow
 */
async function main() {
  const mod = process.env.SPIKE_CODE === "v2" ? await import("./workflow-v2") : await import("./workflow-v1");
  DBOS.setConfig({
    name: "agent-vybd",
    systemDatabaseUrl: process.env.SPIKE_APP_URL!,
    systemDatabaseSchemaName: "dbos",
    // The app role can't run DDL; the owner migrates DBOS's schema (see run.ts).
    runMigrations: false,
    ...(process.env.SPIKE_VERSION ? { applicationVersion: process.env.SPIKE_VERSION } : {}),
    logLevel: "warn",
  });
  await DBOS.launch();
  const startId = process.env.SPIKE_START_ID;
  if (startId) {
    const wait = Number(process.env.SPIKE_WAIT_SECONDS ?? 72 * 3600);
    await DBOS.startWorkflow(mod.approval, { workflowID: startId })(wait);
  }
  console.log(JSON.stringify({ ready: true, pid: process.pid, code: process.env.SPIKE_CODE, version: process.env.SPIKE_VERSION || "hash" }));
  setInterval(() => {}, 1 << 30);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
