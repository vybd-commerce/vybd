import { DBOS } from "@dbos-inc/dbos-sdk";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

/** Advisory lock key for database setup (any fixed number; this is "vybd" in ASCII). */
const SETUP_LOCK = 0x76796264;

/**
 * Migrate as the owner, then make sure the app's login role exists and belongs to app_rls.
 * The app role comes from the app URL (user + password), so local, test and CI each configure it in one place.
 * In hosted Postgres (Neon) create the login role once by hand; this only creates it when it is missing.
 *
 * Safe to run from several places at once: web and worker each run it as their pre-deploy step. A session advisory
 * lock makes the second wait for the first, then find nothing left to do.
 */
export async function setupDatabase(ownerUrl: string, appUrl: string, opts: { reset?: boolean } = {}) {
  const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  try {
    // max: 1 keeps every statement on this one session, which holds the lock until sql.end(). Poll for it rather than
    // block: DBOS's migration builds indexes CONCURRENTLY, which waits for every running statement, including a
    // blocked pg_advisory_lock() call, so the two setups would wait on each other forever.
    while (!(await sql<{ ok: boolean }[]>`select pg_try_advisory_lock(${SETUP_LOCK}) as ok`)[0].ok) {
      await new Promise((r) => setTimeout(r, 500));
    }
    if (opts.reset) {
      await sql`drop schema if exists public cascade`;
      await sql`drop schema if exists drizzle cascade`;
      await sql`drop schema if exists dbos cascade`;
      await sql`create schema public`;
    }
    await sql`create extension if not exists vector`;
    await migrate(drizzle(sql), { migrationsFolder: "drizzle" });

    const app = new URL(appUrl);
    const role = decodeURIComponent(app.username);
    const password = decodeURIComponent(app.password);
    if (!/^[a-z_][a-z0-9_]*$/.test(role)) throw new Error(`Unsafe app role name: ${role}`);
    const owner = decodeURIComponent(new URL(ownerUrl).username);
    if (role === owner) throw new Error("The app must not connect as the table owner: give it its own role.");
    const [exists] = await sql`select 1 from pg_roles where rolname = ${role}`;
    if (!exists) {
      await sql.unsafe(`create role ${role} login password '${password.replace(/'/g, "''")}' nosuperuser nobypassrls`);
    }
    await sql.unsafe(`grant app_rls to ${role}`);
    // DBOS's own tables (durable runs): migrated by the owner, used by the app role, which can't run DDL.
    await DBOS.migrate(ownerUrl, { schemaName: "dbos", applicationRole: "app_rls" });
  } finally {
    await sql.end();
  }
}
