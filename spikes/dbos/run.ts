/**
 * P0-5 spike: does DBOS give us durable agent runs on our Postgres?
 * Each scenario runs real worker processes, kills them with SIGKILL, starts new ones ("deploys") and checks
 * what the workflow did through the side effects it recorded. Run: pnpm spike:dbos
 */
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { DBOS, DBOSClient } from "@dbos-inc/dbos-sdk";
import { config } from "dotenv";
import postgres from "postgres";

config({ path: ".env.local" });
const OWNER_URL = process.env.DATABASE_URL_OWNER!;
const APP_URL = process.env.DATABASE_URL!;
const RUN = Date.now().toString(36);
const id = (name: string) => `spike-${RUN}-${name}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
let client: DBOSClient;
const workers = new Set<ChildProcess>();

type WorkerEnv = { code: "v1" | "v2"; version?: string; startId?: string; waitSeconds?: number; crashInApply?: boolean };

async function startWorker(env: WorkerEnv): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["--import", "tsx", path.join("spikes", "dbos", "worker.ts")], {
    env: {
      ...process.env,
      SPIKE_APP_URL: APP_URL,
      SPIKE_CODE: env.code,
      SPIKE_VERSION: env.version ?? "",
      SPIKE_START_ID: env.startId ?? "",
      SPIKE_WAIT_SECONDS: String(env.waitSeconds ?? 72 * 3600),
      SPIKE_CRASH_IN_APPLY: env.crashInApply ? "1" : "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  workers.add(child);
  child.on("exit", () => workers.delete(child));
  let err = "";
  child.stderr!.on("data", (d) => (err += d));
  await new Promise<void>((resolve, reject) => {
    child.stdout!.on("data", (d) => String(d).includes('"ready":true') && resolve());
    child.on("exit", (code) => reject(new Error(`worker exited (${code}) before ready: ${err.slice(0, 500)}`)));
  });
  return child;
}

async function kill(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((r) => child.once("exit", r));
  child.kill("SIGKILL");
  await exited;
}

async function status(wf: string) {
  return (await client.getWorkflow(wf))?.status;
}

async function waitFor(what: string, check: () => Promise<boolean>, timeoutMs = 20_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await check()) return;
    await sleep(200);
  }
  throw new Error(`timed out waiting for: ${what}`);
}

async function effects(wf: string) {
  const rows = await owner<{ kind: string; n: number }[]>`
    select kind, count(*)::int as n from spike.effects where workflow_id = ${wf} group by kind`;
  return Object.fromEntries(rows.map((r) => [r.kind, r.n])) as Record<string, number>;
}

const results: { scenario: string; pass: boolean; detail: string }[] = [];
async function scenario(name: string, fn: () => Promise<string>) {
  process.stdout.write(`… ${name}\n`);
  try {
    const detail = await fn();
    results.push({ scenario: name, pass: true, detail });
  } catch (e) {
    results.push({ scenario: name, pass: false, detail: (e as Error).message });
  } finally {
    await Promise.all([...workers].map(kill));
  }
}

/** Compares with object keys sorted, so effect counts match whatever order the database returns them in. */
const canon = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x));
function expectEq(label: string, actual: unknown, expected: unknown) {
  if (canon(actual) !== canon(expected)) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

async function setup() {
  await owner`create schema if not exists spike`;
  await owner`create table if not exists spike.effects (
    id bigserial primary key, workflow_id text not null, kind text not null, once_key text unique, at timestamptz not null default now())`;
  await owner`grant usage on schema spike to app_rls`;
  await owner`grant select, insert on spike.effects to app_rls`;
  await owner`grant usage on sequence spike.effects_id_seq to app_rls`;
  // DBOS's own tables: migrated by the owner, used by the app role (which can't run DDL).
  await DBOS.migrate(OWNER_URL, { schemaName: "dbos", applicationRole: "app_rls" });
  client = await DBOSClient.create({ systemDatabaseUrl: APP_URL, systemDatabaseSchemaName: "dbos" });
}

async function main() {
  await setup();

  await scenario("A. Crash while waiting 72 h for approval; new process resumes; approval applied once", async () => {
    const wf = id("A");
    const w1 = await startWorker({ code: "v1", version: "p0", startId: wf });
    await waitFor("proposed", async () => (await effects(wf)).proposed === 1);
    await kill(w1);
    await startWorker({ code: "v1", version: "p0" });
    await sleep(2000);
    expectEq("status after restart", await status(wf), "PENDING");
    expectEq("effects before approval", await effects(wf), { proposed: 1 });
    // The owner double-clicks Approve: same idempotency key, one delivery.
    await client.send(wf, "approved", "approval", `approve-${wf}`);
    await client.send(wf, "approved", "approval", `approve-${wf}`);
    await waitFor("success", async () => (await status(wf)) === "SUCCESS");
    expectEq("effects", await effects(wf), { proposed: 1, apply_attempt: 1, applied: 1 });
    return "resumed after SIGKILL; propose not re-run; double approval delivered once; applied once";
  });

  await scenario("B. Deploy new code while waiting (pinned version + DBOS.patch)", async () => {
    const wf = id("B");
    const w1 = await startWorker({ code: "v1", version: "p0", startId: wf });
    await waitFor("proposed", async () => (await effects(wf)).proposed === 1);
    await kill(w1);
    const fresh = id("B-new");
    await startWorker({ code: "v2", version: "p0", startId: fresh, waitSeconds: 60 });
    await client.send(wf, "approved", "approval", `approve-${wf}`);
    await waitFor("old run success", async () => (await status(wf)) === "SUCCESS");
    expectEq("old run (started on v1) effects", await effects(wf), { proposed: 1, apply_attempt: 1, applied: 1 });
    await waitFor("new run notified", async () => (await effects(fresh)).v2_notified === 1);
    expectEq("new run (started on v2) effects", await effects(fresh), { proposed: 1, v2_notified: 1 });
    return "v2 process resumed the v1 run on the old path; new runs take the patched path";
  });

  await scenario("C. Deploy new code while waiting (DBOS default version = code hash)", async () => {
    const wf = id("C");
    const w1 = await startWorker({ code: "v1", startId: wf });
    await waitFor("proposed", async () => (await effects(wf)).proposed === 1);
    const v1Version = (await client.getWorkflow(wf))?.applicationVersion;
    await kill(w1);
    await startWorker({ code: "v2" });
    await client.send(wf, "approved", "approval", `approve-${wf}`);
    await sleep(5000);
    const s = await client.getWorkflow(wf);
    expectEq("status 5 s after approval", s?.status, "PENDING");
    expectEq("effects", await effects(wf), { proposed: 1 });
    await client.cancelWorkflow(wf);
    return `run stuck PENDING: started on version ${v1Version}, the new code has a different hash, so it is not recovered`;
  });

  await scenario("D. Approval expires while the worker is down; restart doesn't reset the timer", async () => {
    const wf = id("D");
    const w1 = await startWorker({ code: "v1", version: "p0", startId: wf, waitSeconds: 4 });
    await waitFor("proposed", async () => (await effects(wf)).proposed === 1);
    await kill(w1);
    await sleep(6000);
    const restartedAt = Date.now();
    await startWorker({ code: "v1", version: "p0" });
    await waitFor("success", async () => (await status(wf)) === "SUCCESS", 10_000);
    const took = Date.now() - restartedAt;
    expectEq("effects", await effects(wf), { proposed: 1, expired: 1 });
    if (took > 3500) throw new Error(`expiry took ${took} ms after restart: the 4 s timer restarted`);
    return `expired ${took} ms after restart (deadline is durable, not reset); nothing applied`;
  });

  await scenario("E. Crash inside the apply step after its side effect", async () => {
    const wf = id("E");
    const w1 = await startWorker({ code: "v1", version: "p0", startId: wf, crashInApply: true });
    await waitFor("proposed", async () => (await effects(wf)).proposed === 1);
    await client.send(wf, "approved", "approval", `approve-${wf}`);
    await new Promise((r) => (w1.exitCode !== null || w1.signalCode !== null ? r(null) : w1.once("exit", r)));
    await startWorker({ code: "v1", version: "p0", crashInApply: true });
    await waitFor("success", async () => (await status(wf)) === "SUCCESS");
    expectEq("effects", await effects(wf), { proposed: 1, apply_attempt: 2, crashed: 1, applied: 1 });
    return "apply step ran twice (at-least-once), the idempotency key kept the change to one";
  });

  await scenario("F. Starting a run twice with the same id", async () => {
    const wf = id("F");
    const w1 = await startWorker({ code: "v1", version: "p0", startId: wf });
    await waitFor("proposed", async () => (await effects(wf)).proposed === 1);
    await kill(w1);
    await startWorker({ code: "v1", version: "p0", startId: wf });
    await sleep(1500);
    expectEq("effects", await effects(wf), { proposed: 1 });
    await client.cancelWorkflow(wf);
    return "second start returned the existing run; nothing ran twice";
  });

  console.log("\nP0-5 DBOS spike results");
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.scenario}\n      ${r.detail}`);
  const failed = results.filter((r) => !r.pass).length;
  await client.destroy();
  await owner.end();
  process.exit(failed ? 1 : 0);
}

main().catch(async (e) => {
  console.error(e);
  await Promise.all([...workers].map(kill));
  process.exit(1);
});
