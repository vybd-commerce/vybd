import path from "node:path";
import { config } from "dotenv";
import { defineConfig } from "vitest/config";

config({ path: ".env.local" });

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src"), "server-only": path.resolve(import.meta.dirname, "tests/stubs/server-only.ts") },
  },
  test: {
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://vybd_app:vybd_app@localhost:5434/vybd_test",
      AUTH_SECRET: process.env.AUTH_SECRET ?? "test-only-secret",
      APP_URL: "http://localhost:3000",
    },
    globalSetup: ["tests/global-setup.ts"],
    // next-auth imports "next/server" without an extension, which only Next's bundler resolves; let Vite handle it.
    server: { deps: { inline: ["next-auth"] } },
    fileParallelism: false,
  },
});
