import "server-only";
import { createRegistry, createToolRunner } from "@/lib/core";
import { createApprovalService, createPolicyEngine } from "@/lib/policy";
import { createRuntime, dbosDispatcher } from "@/lib/runtime";
import { TOOLS } from "@/lib/tools";

/**
 * The composition root: one tool table, one policy engine, one runner and one approvals service,
 * shared by every surface (web, MCP, worker). Surfaces import from here, never build their own.
 */
export const registry = createRegistry(TOOLS);
export const policy = createPolicyEngine();
export const runner = createToolRunner({ registry, policy });
/** Starts, reads and resumes runs; the runs themselves execute in the worker (src/worker). */
export const runtime = createRuntime({ dispatcher: dbosDispatcher() });
export const approvals = createApprovalService({ runner, onDecided: (e) => runtime.approvalDecided(e) });
