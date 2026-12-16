import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "@/db";
import { anthropicModel, PROMPT_VERSION } from "@/lib/runtime";
import { BEHAVIOUR_CASES } from "./cases";
import { report, runCase, type CaseResult } from "./harness";

/**
 * Behaviour evals against Claude (P0-18). `pnpm eval:fast` (pull requests) or `pnpm eval:full` (nightly).
 * EVAL_SUITE=fast|full, EVAL_TRIALS overrides trials per case. Spends real money: about $0.10-0.20 per trial.
 *
 * Without credentials it skips, unless EVAL_REQUIRED=1 (the nightly job), where a skip would hide a broken gate.
 */

const suite = process.env.EVAL_SUITE === "full" ? "full" : "fast";
const trials = Number(process.env.EVAL_TRIALS) || (suite === "full" ? 3 : 1);
const cases = BEHAVIOUR_CASES.filter((c) => suite === "full" || c.fast);

// .env.local has ANTHROPIC_API_KEY= (empty). An empty key would shadow an `ant auth login` profile.
if (process.env.ANTHROPIC_API_KEY === "") delete process.env.ANTHROPIC_API_KEY;
const hasCredentials = !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE || existsSync(path.join(homedir(), ".config", "anthropic")));
const required = process.env.EVAL_REQUIRED === "1";

// Same model, thinking and effort as production (anthropicModel); more retries, since CI shares rate limits.
const model = hasCredentials ? anthropicModel({ client: new Anthropic({ maxRetries: 5 }) }) : null;
const results: CaseResult[] = [];

afterAll(async () => {
  if (results.length) {
    const md = report(results, { suite, model: model?.name ?? "none", promptVersion: PROMPT_VERSION });
    console.log(`\n${md}\n`);
    const dir = path.resolve("evals/results");
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const json = { suite, model: model?.name, promptVersion: PROMPT_VERSION, at: new Date().toISOString(), results: results.map(({ trials, ...r }) => ({ ...r, trials: trials.map(({ observed, ...t }) => ({ ...t, toolCalls: observed?.toolCalls, replies: observed?.replies })) })) };
    writeFileSync(path.join(dir, `${suite}-${stamp}.json`), JSON.stringify(json, null, 2));
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
  }
  await sql.end();
});

describe(`behaviour evals (${suite}, ${trials} trial${trials > 1 ? "s" : ""} per case)`, () => {
  it("has credentials, or is allowed to skip", () => {
    if (!hasCredentials) console.warn("Behaviour evals skipped: no Anthropic credentials (set ANTHROPIC_API_KEY, or run `ant auth login`).");
    expect(hasCredentials || !required).toBe(true);
  });

  for (const c of cases) {
    it.skipIf(!model)(c.name, async () => {
      const r = await runCase(c, model!, trials);
      results.push(r);
      const why = r.trials.flatMap((t, i) => (t.passed ? [] : [`trial ${i + 1}: ${t.failed.join("; ")}`]));
      expect(r.passed, why.join("\n")).toBe(true);
    });
  }
});
