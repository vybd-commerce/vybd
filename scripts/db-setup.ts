import { config } from "dotenv";
import { setupDatabase } from "./db-lib";

config({ path: ".env.local" });

const owner = process.env.DATABASE_URL_OWNER;
const app = process.env.DATABASE_URL;
if (!owner || !app) throw new Error("Set DATABASE_URL_OWNER (migrations) and DATABASE_URL (app role) in .env.local");

setupDatabase(owner, app, { reset: process.argv.includes("--reset") }).then(
  () => console.log("Database migrated; app role ready."),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
