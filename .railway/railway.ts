import { defineRailway, project, service, volume } from "railway/iac";

// Railway infrastructure as code for the app service (replaced railway.json,
// 2026-12-31). Preview with `railway config plan` before `railway config apply`.
//
// This repository manages only its own resources in the environment; the
// Postgres service (pgvector-railway) is not declared here and is left alone.
// See https://docs.railway.com/infrastructure-as-code#multi-repo-projects
export const partial = "vybd";

export default defineRailway(() => {
  // Uploaded files (UPLOAD_DIR=/data). Only the web app reads or writes it.
  const uploads = volume("vybd-volume", { region: "iad", sizeMB: 5000 });

  const vybd = service("vybd", {
    build: { buildEnvironment: "V3", builder: "DOCKERFILE", dockerfilePath: "Dockerfile" },
    deploy: { restartPolicyType: "ALWAYS" },
    healthcheck: "/api/health",
    healthcheckTimeout: 300,
    replicas: { iad: 1 },
    domains: ["app.vybd.ai"],
    volumeMounts: { "/data": uploads },
  });

  return project("vybd", {
    // Variables stay in Railway; this file never reads or writes them.
    variables: { managed: false },
    resources: [vybd, uploads],
  });
});
