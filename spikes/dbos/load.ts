/** How much does a worker pay for runs that sit waiting on approval? Starts N waiting runs, reports memory and DB connections. */
import { DBOS } from "@dbos-inc/dbos-sdk";
import { config } from "dotenv";
import postgres from "postgres";

config({ path: ".env.local" });
process.env.SPIKE_APP_URL = process.env.DATABASE_URL;
const N = Number(process.argv[2] ?? 1000);

async function main() {
  const { approval } = await import("./workflow-v1");
  DBOS.setConfig({ name: "agent-vybd", systemDatabaseUrl: process.env.DATABASE_URL!, systemDatabaseSchemaName: "dbos", runMigrations: false, applicationVersion: "load", logLevel: "warn" });
  await DBOS.launch();
  global.gc?.();
  const before = process.memoryUsage().rss;
  const run = Date.now().toString(36);
  const t0 = Date.now();
  for (let i = 0; i < N; i++) await DBOS.startWorkflow(approval, { workflowID: `load-${run}-${i}` })(72 * 3600);
  const started = Date.now() - t0;
  await new Promise((r) => setTimeout(r, 5000));
  global.gc?.();
  const after = process.memoryUsage().rss;
  const owner = postgres(process.env.DATABASE_URL_OWNER!, { max: 1 });
  const [c] = await owner`select count(*)::int as n from pg_stat_activity where usename = 'agent_vybd_app'`;
  const [w] = await owner`select count(*)::int as n from dbos.workflow_status where workflow_uuid like ${`load-${run}-%`} and status = 'PENDING'`;
  console.log(JSON.stringify({ waiting: w.n, startMs: started, rssBeforeMB: Math.round(before / 1e6), rssAfterMB: Math.round(after / 1e6), perRunKB: Math.round((after - before) / N / 1e3), appConnections: c.n }));
  await owner`update dbos.workflow_status set status = 'CANCELLED' where workflow_uuid like ${`load-${run}-%`}`;
  await owner.end();
  process.exit(0);
}
main();
