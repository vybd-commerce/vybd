import { config } from "dotenv";
import { defineConfig } from "drizzle-kit";

config({ path: ".env.local" });

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  // drizzle-kit (generate, studio) works as the owner; the app never does.
  dbCredentials: { url: process.env.DATABASE_URL_OWNER! },
});
