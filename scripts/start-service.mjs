import { spawn } from "node:child_process";
import { startProblems } from "./start-checks.mjs";

/**
 * Production start for one service: `node scripts/start-service.mjs web|worker`.
 * The database is already updated: Railway runs `scripts/db-setup.ts` as each service's pre-deploy step.
 * Checks the settings, then runs the service without the owner's login, and passes stop signals through.
 */
const role = process.argv[2];
const commands = {
  web: () => ["node_modules/next/dist/bin/next", "start", "-p", process.env.PORT || "3000"],
  worker: () => ["--conditions=react-server", "--import", "tsx", "src/worker/index.ts"],
};
if (!commands[role]) {
  console.error(`[start] Say which service to start: web or worker (got "${role ?? ""}").`);
  process.exit(1);
}

const problems = startProblems(process.env, role);
if (problems.length) {
  console.error(`[start] Not starting the ${role}:\n${problems.map((p) => `- ${p}`).join("\n")}`);
  process.exit(1);
}

// The running service never holds the owner's login.
const env = { ...process.env };
delete env.DATABASE_URL_OWNER;
const child = spawn(process.execPath, commands[role](), { stdio: "inherit", env });
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
