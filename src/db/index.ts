import "server-only";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

// Reuse the client across hot reloads in dev.
const globalForDb = globalThis as unknown as { pg?: postgres.Sql };
export const sql = globalForDb.pg ?? postgres(url, { max: 10, idle_timeout: 20, connection: { TimeZone: "UTC" } });
if (process.env.NODE_ENV !== "production") globalForDb.pg = sql;

export const db = drizzle(sql, { schema });
export { schema };
export type DB = typeof db;
export type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
