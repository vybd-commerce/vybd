import { afterAll, describe, expect, it } from "vitest";
import { listenSql, sql } from "@/db";
import { isPooledUrl, resolveListenUrl } from "@/db/listen-url";

const POOLED = "postgres://u:p@ep-cool-1234-pooler.us-east-2.aws.neon.tech/db?sslmode=require";
const DIRECT = "postgres://u:p@ep-cool-1234.us-east-2.aws.neon.tech/db?sslmode=require";

afterAll(async () => {
  await sql.end();
});

it("shares the main client when there is no separate direct address", () => {
  expect(listenSql).toBe(sql);
});

describe("resolveListenUrl", () => {
  it("detects Neon pooled hosts", () => {
    expect(isPooledUrl(POOLED)).toBe(true);
    expect(isPooledUrl(DIRECT)).toBe(false);
    expect(isPooledUrl("postgres://localhost:5434/vybd")).toBe(false);
  });

  it("uses DATABASE_URL_DIRECT whenever it is set", () => {
    expect(resolveListenUrl({ DATABASE_URL: POOLED, DATABASE_URL_DIRECT: DIRECT })).toEqual({ url: DIRECT });
  });

  it("warns when only a pooled URL is configured", () => {
    const r = resolveListenUrl({ DATABASE_URL: POOLED, DATABASE_URL_DIRECT: "  " });
    expect(r.url).toBe(POOLED);
    expect(r.warning).toMatch(/DATABASE_URL_DIRECT/);
  });

  it("uses a plain DATABASE_URL without warning", () => {
    expect(resolveListenUrl({ DATABASE_URL: "postgres://localhost:5432/x" })).toEqual({ url: "postgres://localhost:5432/x" });
  });

  it("throws without any URL", () => {
    expect(() => resolveListenUrl({})).toThrow(/DATABASE_URL/);
  });
});
