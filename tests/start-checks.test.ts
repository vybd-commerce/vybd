import { describe, expect, it } from "vitest";
import { startProblems } from "../scripts/start-checks.mjs";

const good = {
  DATABASE_URL: "postgres://vybd_app:a@db/vybd",
  DATABASE_URL_OWNER: "postgres://postgres:b@db/vybd",
  AUTH_SECRET: "x".repeat(44),
  APP_URL: "https://app.vybd.ai",
  UPLOAD_DIR: "/data/uploads",
  AUTH_GOOGLE_ID: "id",
  AUTH_GOOGLE_SECRET: "secret",
};

describe("starting in production", () => {
  it("starts with everything set, with Google or email sign-in", () => {
    expect(startProblems(good)).toEqual([]);
    expect(startProblems({ ...good, AUTH_GOOGLE_ID: "", AUTH_RESEND_KEY: "k", AUTH_EMAIL_FROM: "a@b.co" })).toEqual([]);
  });
  it.each([
    [{ AUTH_SECRET: "" }, /AUTH_SECRET is missing/],
    [{ AUTH_SECRET: "short" }, /too short/],
    [{ APP_URL: "http://app.vybd.ai" }, /https/],
    [{ APP_URL: "https://app.vybd.ai/" }, /slash/],
    [{ UPLOAD_DIR: undefined }, /lost on the next deploy/],
    [{ AUTH_GOOGLE_ID: "" }, /Nobody could sign in/],
    [{ BETA_GATE: "off" }, /lets anyone sign up/],
    [{ DATABASE_URL: good.DATABASE_URL_OWNER }, /not the owner/],
  ])("refuses %o", (change, why) => {
    expect(startProblems({ ...good, ...change }).join(" ")).toMatch(why);
  });
});
