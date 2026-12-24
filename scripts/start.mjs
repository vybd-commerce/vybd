import { spawn } from "node:child_process";
import { startProblems } from "./start-checks.mjs";

/**
 * Production start: check the settings, update the database as its owner, then run the web app and the worker side by
 * side (they share the uploads volume). If either stops, both do, and the host starts the pair again.
 */
const problems = startProblems(process.env);
if (problems.length) {
  console.error(`[start] Not starting:\n${problems.map((p) => `- ${p}`).join("\n")}`);
  process.exit(1);
}

const run = (args, env) => spawn(process.execPath, args, { stdio: "inherit", env });
const migrated = await new Promise((done) => run(["--import", "tsx", "scripts/db-setup.ts"], process.env).on("exit", done));
if (migrated !== 0) {
  console.error("[start] The database update failed, so nothing was started.");
  process.exit(1);
}

// The running app never holds the owner's login.
const env = { ...process.env };
delete env.DATABASE_URL_OWNER;
const children = [
  ["web", run(["node_modules/next/dist/bin/next", "start", "-p", env.PORT || "3000"], env)],
  ["worker", run(["--conditions=react-server", "--import", "tsx", "src/worker/index.ts"], env)],
];

let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const [, child] of children) child.kill("SIGTERM");
  setTimeout(() => process.exit(code), 10_000).unref();
  Promise.all(children.map(([, c]) => (c.exitCode !== null || c.signalCode ? null : new Promise((r) => c.once("exit", r))))).then(() => process.exit(code));
}
for (const [name, child] of children)
  child.on("exit", (code) => {
    if (!stopping) console.error(`[start] The ${name} process stopped (${code}); restarting both.`);
    stop(1);
  });
process.on("SIGTERM", () => stop(0));
process.on("SIGINT", () => stop(0));
