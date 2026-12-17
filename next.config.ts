import type { NextConfig } from "next";

// When APP_URL points at a tunnel (to try agent-vybd from Claude Desktop), let the dev server serve that host.
const appHost = process.env.APP_URL ? new URL(process.env.APP_URL).hostname : null;

const nextConfig: NextConfig = {
  cacheComponents: false,
  // DBOS must not be bundled (docs/spikes/dbos.md); the web app only uses its client to queue runs.
  // The PDF and spreadsheet readers (knowledge uploads) load their own workers and data: keep them unbundled too.
  serverExternalPackages: ["@dbos-inc/dbos-sdk", "unpdf", "xlsx"],
  experimental: {
    // Knowledge uploads go through a server action: files up to 10 MB, plus the form around them.
    serverActions: { bodySizeLimit: "11mb" },
  },
  ...(appHost && appHost !== "localhost" && { allowedDevOrigins: [appHost] }),
  turbopack: {
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" },
    },
  },
};

export default nextConfig;
