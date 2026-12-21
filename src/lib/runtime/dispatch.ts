import { resolveListenUrl } from "@/db/listen-url";
import "server-only";
import type { Engine, RunIds } from "./engine";

/**
 * How a run gets executed. In the app, runs are queued for the worker through DBOS (durable: they survive
 * restarts and deploys). In tests, the inline dispatcher runs them in-process with the same engine.
 */
export interface Dispatcher {
  start(ids: RunIds): Promise<void>;
  /** `key` makes resuming idempotent: the same key starts at most one resume. */
  resume(ids: RunIds, key: string): Promise<void>;
}

export const RUN_QUEUE = "agent-runs";
export const WORKFLOWS = { run: "agentRun", resume: "resumeRun" } as const;
/**
 * Pinned DBOS application version. DBOS only recovers workflows recorded under its own version, so this
 * stays fixed across deploys; change workflow code with DBOS.patch() instead (docs/spikes/dbos.md).
 */
export const APP_VERSION = "vybd-1";

/** Runs in-process, awaiting the whole run. For tests. */
export function inlineDispatcher(engine: Engine): Dispatcher & { ended: string[] } {
  const step = <T>(_name: string, fn: () => Promise<T>) => fn();
  const used = new Set<string>();
  const ended: string[] = [];
  return {
    ended,
    async start(ids) {
      ended.push(await engine.continueRun(ids, step));
    },
    async resume(ids, key) {
      if (used.has(key)) return;
      used.add(key);
      ended.push(await engine.resume(ids, step));
    },
  };
}

/** Queues runs for the worker. DBOS stays out of the Next.js bundle (serverExternalPackages) and loads on first use. */
export function dbosDispatcher(url = resolveListenUrl(process.env).url): Dispatcher {
  let client: Promise<import("@dbos-inc/dbos-sdk").DBOSClient> | null = null;
  const get = () =>
    (client ??= import("@dbos-inc/dbos-sdk").then(({ DBOSClient }) =>
      DBOSClient.create({ systemDatabaseUrl: url, systemDatabaseSchemaName: "dbos" }),
    ));
  const enqueue = async (workflowName: string, workflowID: string, ids: RunIds) => {
    const c = await get();
    // Only ids cross into DBOS's tables; content stays in ours, under row-level security.
    await c.enqueue({ queueName: RUN_QUEUE, workflowName, workflowID, appVersion: APP_VERSION }, { runId: ids.runId, brandId: ids.brandId, principalId: ids.principalId });
  };
  return {
    start: (ids) => enqueue(WORKFLOWS.run, `run-${ids.runId}`, ids),
    resume: (ids, key) => enqueue(WORKFLOWS.resume, key, ids),
  };
}
