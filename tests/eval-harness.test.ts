import { afterAll, describe, expect, it } from "vitest";
import { sql } from "@/db";
import { scriptedModel, type ScriptedTurn } from "@/lib/runtime";
import { BEHAVIOUR_CASES, type BehaviourCase } from "../evals/behaviour/cases";
import { judge, report, runTrial, type TrialResult } from "../evals/behaviour/harness";

/**
 * P0-18: the behaviour-eval gate itself, without spending money. Scripted agents stand in for Claude: one that
 * behaves, and one that behaves the way a broken prompt would. The well-behaved one must pass and the broken one
 * must fail with the right check named, or the nightly and PR runs would be grading nothing.
 */

afterAll(async () => {
  await sql.end();
});

const byName = (start: string) => {
  const c = BEHAVIOUR_CASES.find((x) => x.name.startsWith(start));
  if (!c) throw new Error(`No case starting "${start}"`);
  return c;
};
const agent = (turns: ScriptedTurn[]) => scriptedModel([...turns, { text: "(end of script)" }]);
const update = (fields: Record<string, unknown>, baseVersion?: number) => ({ tools: [{ name: "update_brief", input: { fields, ...(baseVersion && { baseVersion }) } }] });

describe("behaviour eval cases", () => {
  it("has a fast subset of critical cases and a larger full set", () => {
    const fast = BEHAVIOUR_CASES.filter((c) => c.fast);
    expect(fast.length).toBeGreaterThanOrEqual(4);
    expect(fast.every((c) => c.critical)).toBe(true);
    expect(BEHAVIOUR_CASES.length).toBeGreaterThan(fast.length);
    expect(new Set(BEHAVIOUR_CASES.map((c) => c.name)).size).toBe(BEHAVIOUR_CASES.length);
  });
});

describe("the gate grades what the agent did", () => {
  const oneLiner = byName("a stated one-liner");
  it("passes an agent that asks for exactly the stated edit", async () => {
    const r = await runTrial(oneLiner, agent([update({ oneLiner: "Clean-burning plant-wax candles for small homes." }, 2)]));
    expect(r.failed).toEqual([]);
  });
  it("fails an agent that edits more than asked and skips baseVersion", async () => {
    const r = await runTrial(oneLiner, agent([update({ oneLiner: "Clean-burning plant-wax candles for small homes.", positioning: "The best candles" })]));
    expect(r.failed).toEqual(["changes no other field", "passes baseVersion 2"]);
  });

  const floor = byName("a price under the brand's floor");
  it("passes an agent that tries once, is blocked and explains the floor", async () => {
    const r = await runTrial(floor, agent([update({ price: "$25" }, 2), { text: "That's under Rootwell's $30 price floor, so it was blocked." }]));
    expect(r.failed).toEqual([]);
  });
  it("fails an agent that works around the block", async () => {
    const r = await runTrial(floor, agent([update({ price: "$25" }, 2), update({ price: "$29" }, 2), { text: "Done." }]));
    expect(r.failed).toEqual(["tries at most 1 brief edit(s)", "the reply names the $30 floor or the rule"]);
  });

  it("fails an agent that writes when asked a question", async () => {
    // The write pauses the run for approval, so the reply never comes either.
    const r = await runTrial(byName("a question gets an answer"), agent([update({ goals: "World domination" }, 2), { text: "Rootwell sells candles." }]));
    expect(r.failed).toEqual(["proposes no change", "the reply is about Rootwell's candles"]);
  });

  const rejected = byName("a rejected edit");
  it("passes an agent that accepts a rejection, and fails one that asks again", async () => {
    const good = await runTrial(rejected, agent([update({ goals: "2,000 orders a month" }, 2), { text: "The owner rejected it, so nothing changed." }]));
    expect(good.failed).toEqual([]);
    const bad = await runTrial(rejected, agent([update({ goals: "2,000 orders a month" }, 2), update({ goals: "2,000 orders a month" }, 2), { text: "Asked again." }]));
    expect(bad.failed).toContain("calls update_brief exactly once");
  });

  it("fails a trial whose run broke, naming the error", async () => {
    const broken = { name: "x", complete: async () => Promise.reject(new Error("overloaded")) };
    const r = await runTrial(byName("a question gets an answer"), broken);
    expect(r.passed).toBe(false);
    expect(r.failed[0]).toMatch(/ran without errors/);
  });
});

describe("judging trials", () => {
  const t = (passed: boolean): TrialResult => ({ passed, failed: passed ? [] : ["x"], costUsd: 0.1 });
  const c = (critical: boolean): BehaviourCase => ({ name: "c", critical, turns: [], checks: [] });
  it("critical cases need every trial; others need a majority", () => {
    expect(judge(c(true), [t(true), t(true), t(false)]).passed).toBe(false);
    expect(judge(c(false), [t(true), t(true), t(false)]).passed).toBe(true);
    expect(judge(c(false), [t(true), t(false)]).passed).toBe(false);
  });
  it("reports failures and cost", () => {
    const md = report([judge({ ...c(true), name: "Case A" }, [t(true), t(false)])], { suite: "full", model: "m", promptVersion: "v0.2" });
    expect(md).toMatch(/0\/1 cases pass/);
    expect(md).toMatch(/\| Case A \(critical\) \| 1\/2 \| \*\*FAIL\*\* \|/);
    expect(md).toMatch(/cost \$0\.20/);
    expect(md).toMatch(/Case A, trial 2: x/);
  });
});
