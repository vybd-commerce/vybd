import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.mjs";

/** Behaviour evals (P0-18): model calls, so kept out of `pnpm test`. Run with `pnpm eval:fast` or `pnpm eval:full`. */
export default mergeConfig(
  base,
  defineConfig({
    test: {
      include: ["evals/**/*.eval.ts"],
      // A trial is a few model turns with thinking; the full set runs several per case.
      testTimeout: 15 * 60_000,
      hookTimeout: 120_000,
    },
  }),
);
