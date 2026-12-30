import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupDatabase } from "../scripts/db-lib";

// Web and worker each run db-setup as their pre-deploy step, so two can start at once. Run against a scratch
// database of its own, so the shared test database isn't touched.
const owner = new URL(process.env.TEST_DATABASE_URL_OWNER ?? "postgres://vybd:vybd@localhost:5434/vybd_test");
const app = new URL(process.env.TEST_DATABASE_URL ?? "postgres://vybd_app:vybd_app@localhost:5434/vybd_test");
const name = `vybd_setup_${process.pid}`;
const at = (u: URL) => Object.assign(new URL(u), { pathname: `/${name}` }).toString();
const admin = postgres(owner.toString(), { max: 1, onnotice: () => {} });

beforeAll(async () => {
  await admin.unsafe(`drop database if exists ${name}`);
  await admin.unsafe(`create database ${name}`);
});
afterAll(async () => {
  await admin.unsafe(`drop database if exists ${name} with (force)`);
  await admin.end();
});

describe("database setup", () => {
  it("can run from two services at once: one waits, both succeed, each migration runs once", async () => {
    await Promise.all([setupDatabase(at(owner), at(app)), setupDatabase(at(owner), at(app))]);
    const sql = postgres(at(owner), { max: 1, onnotice: () => {} });
    try {
      const [{ applied }] = await sql<{ applied: number }[]>`select count(*)::int as applied from drizzle.__drizzle_migrations`;
      const [{ distinct }] = await sql<{ distinct: number }[]>`select count(distinct hash)::int as distinct from drizzle.__drizzle_migrations`;
      expect(applied).toBeGreaterThan(30);
      expect(distinct).toBe(applied);
    } finally {
      await sql.end();
    }
  }, 120_000);
});
