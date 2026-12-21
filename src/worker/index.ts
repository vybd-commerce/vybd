import { DBOS } from "@dbos-inc/dbos-sdk";
import { resolveListenUrl } from "@/db/listen-url";
import { initTracing } from "@/lib/core";
import { createEngine, defaultModel, APP_VERSION, RUN_QUEUE } from "@/lib/runtime";
import { registry, runner, runtime } from "@/lib/system";
import { registerWorkflows } from "./workflows";

/**
 * The worker process: runs agent runs and the approval sweep. Start with `pnpm worker`, next to `pnpm dev`.
 * The web app only queues work; this process does it, durably (DBOS keeps its state in Postgres).
 */
async function main() {
  const stopTracing = initTracing({ service: "vybd-worker" });
  const model = defaultModel();
  const engine = createEngine({ model, runner, registry });
  const { sweep } = registerWorkflows(engine, runtime);

  DBOS.setConfig({
    name: "vybd",
    // DBOS listens for notifications, so it needs the direct connection too.
    systemDatabaseUrl: resolveListenUrl(process.env).url,
    systemDatabaseSchemaName: "dbos",
    // The app role can't run DDL; `pnpm db:migrate` migrates DBOS's schema as the owner.
    runMigrations: false,
    applicationVersion: process.env.WORKER_VERSION || APP_VERSION,
    logLevel: "warn",
  });
  await DBOS.launch();
  await DBOS.registerQueue(RUN_QUEUE, { workerConcurrency: 10 });
  await DBOS.applySchedules([{ scheduleName: "approval-sweep", workflowFn: sweep, schedule: "* * * * *" }]);
  console.log(
    `[worker] ready: model ${model.name}, version ${process.env.WORKER_VERSION || APP_VERSION}, tracing ${process.env.LANGFUSE_BASE_URL ? `to ${process.env.LANGFUSE_BASE_URL}` : "off"}`,
  );

  const stop = async () => {
    await DBOS.shutdown();
    await stopTracing();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
