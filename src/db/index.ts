import "server-only";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { isPooledUrl, resolveListenUrl } from "./listen-url";
import * as schema from "./schema";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

// Reuse the clients across hot reloads in dev.
const globalForDb = globalThis as unknown as { pg?: postgres.Sql; pgListen?: postgres.Sql };
// Neon's pooled endpoint (PgBouncer, transaction mode) can't keep prepared statements. Row-level security still
// works through it: withBrand() sets its context per transaction.
const pooled = isPooledUrl(url);
export const sql =
  globalForDb.pg ??
  postgres(url, {
    max: Number(process.env.DB_POOL_MAX || (pooled ? 5 : 10)),
    prepare: !pooled,
    idle_timeout: 20,
    connection: { TimeZone: "UTC" },
  });
if (process.env.NODE_ENV !== "production") globalForDb.pg = sql;

// LISTEN needs a session-level connection, which a pooled endpoint doesn't give, so live events get their own
// client when DATABASE_URL_DIRECT names another address. Otherwise they share the main one.
const direct = resolveListenUrl(process.env);
if (direct.warning) console.warn(`[db] ${direct.warning}`);
export const listenSql =
  direct.url === url ? sql : (globalForDb.pgListen ?? postgres(direct.url, { max: 1, connection: { TimeZone: "UTC" } }));
if (process.env.NODE_ENV !== "production" && listenSql !== sql) globalForDb.pgListen = listenSql;

export const db = drizzle(sql, { schema });
export { schema };
export type DB = typeof db;
export type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
