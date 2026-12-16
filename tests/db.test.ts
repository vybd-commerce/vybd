import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";

const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
afterAll(() => sql.end());

describe("test database", () => {
  it("is migrated and has pgvector", async () => {
    const [brands] = await sql`select to_regclass('public.brands') as t`;
    expect(brands.t).toBe("brands");
    const [ext] = await sql`select extname from pg_extension where extname = 'vector'`;
    expect(ext?.extname).toBe("vector");
  });
});
