import { defineRailway, project, service, volume } from "railway/iac";

// Railway infrastructure as code for the app. Preview with `railway config plan`
// and read every change before `railway config apply`.
//
// Two services from one Dockerfile: `vybd` (web: pages, API, MCP; holds the
// uploads volume and app.vybd.ai) and `worker` (DBOS: agent runs and sweeps).
// Each updates the database in its pre-deploy step; db-setup takes an advisory
// lock, so whichever runs second finds nothing left to do, and neither starts
// new code on an old schema.
//
// This repository manages only its own resources in the environment; the
// Postgres service (pgvector-railway) is not declared here and is left alone.
// See https://docs.railway.com/infrastructure-as-code#multi-repo-projects
export const partial = "vybd";

const build = { buildEnvironment: "V3", builder: "DOCKERFILE", dockerfilePath: "Dockerfile" } as const;
const migrate = "node --import tsx scripts/db-setup.ts";

export default defineRailway((ctx) => {
  // production serves app.vybd.ai; staging (from main) serves staging.app.vybd.ai.
  // IaC can't register a new custom domain: add one with `railway domain` first, then list it here.
  const domains = [ctx.isEnvironment("production") ? "app.vybd.ai" : "staging.app.vybd.ai"];

  // Uploaded files (UPLOAD_DIR=/data/uploads). Only the web service mounts it.
  const uploads = volume("vybd-volume", { region: "iad", sizeMB: 5000 });

  const vybd = service("vybd", {
    build,
    deploy: { restartPolicyType: "ALWAYS" },
    preDeploy: migrate,
    start: "node scripts/start-service.mjs web",
    healthcheck: "/api/health",
    healthcheckTimeout: 300,
    replicas: { iad: 1 },
    domains,
    volumeMounts: { "/data": uploads },
  });

  // No domain and no health check path: the worker serves no HTTP. Railway
  // restarts it if the process exits.
  const worker = service("worker", {
    build,
    deploy: { restartPolicyType: "ALWAYS" },
    preDeploy: migrate,
    start: "node scripts/start-service.mjs worker",
    replicas: { iad: 1 },
  });

  return project("vybd", {
    // Variables stay in Railway; this file never reads or writes them.
    variables: { managed: false },
    resources: [vybd, worker, uploads],
  });
});
