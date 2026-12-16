import { setupDatabase } from "../scripts/db-lib";

// Rebuilds the test database from migrations before every run. Tests then connect as the app role.
export default async function setup() {
  const owner = process.env.TEST_DATABASE_URL_OWNER ?? "postgres://vybd:vybd@localhost:5434/agent_vybd_test";
  const app = process.env.TEST_DATABASE_URL ?? "postgres://agent_vybd_app:agent_vybd_app@localhost:5434/agent_vybd_test";
  await setupDatabase(owner, app, { reset: true });
}
