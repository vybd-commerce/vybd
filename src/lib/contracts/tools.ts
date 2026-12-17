import type { z } from "zod";
import type { Ctx, MemberRole, Surface, Visibility } from "./ctx";

/**
 * Everything an agent can do is a tool (rule 3), declared once with defineTool() in the one tool table
 * that web, MCP, Slack and the worker share.
 */

export const ACTION_CLASSES = [
  "read",
  "draft",
  "instant_tool",
  "delegate",
  "write_knowledge",
  "paid_job",
  "post_gig",
  "connector_write",
] as const;
export type ActionClass = (typeof ACTION_CLASSES)[number];

/** Classes that change nothing outside the conversation. Their tools are readOnlyHint over MCP. */
export const READ_ONLY_CLASSES: readonly ActionClass[] = ["read", "draft"];

/** The database handle a tool gets: the brand-scoped transaction its action runs in. Typed by M0. */
export type ToolDb = unknown;

export interface ToolEnv<Db = ToolDb> {
  ctx: Ctx;
  /** Brand-scoped transaction (row-level security applies). Keep slow outside calls out of it. */
  db: Db;
  /** The Action this call runs for. Undefined for read-only calls, which make no Action. */
  actionId?: string;
}

export interface ToolSpec<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType, Db = ToolDb> {
  /** snake_case, unique across the registry. */
  name: string;
  /** What the model reads to decide when to call it. */
  description: string;
  input: I;
  output: O;
  actionClass: ActionClass;
  /** OAuth scope an MCP token needs to see and call the tool. */
  scope: string;
  /** Estimated credits, checked by policy before the call and metered after it. */
  estCredits: number | ((input: z.infer<I>) => number);
  /** The most open visibility the output may carry; the runtime narrows it to the inputs' strictest. */
  visibility: Visibility;
  /** True when the tool returns outside content (web pages, emails, gig evidence): the run becomes tainted. */
  readsExternal?: boolean;
  /**
   * A batch tool: input[key] is a list of independent items (several knowledge items, say). The owner may approve
   * some of them and leave the rest out; the tool then runs with just those, in their original order.
   */
  batch?: { key: string };
  /**
   * Only a person acting for themselves may call it (a settings page); agents and AI apps never see it or run it.
   * For settings an injected instruction must never reach, like the brand's approval rules.
   */
  peopleOnly?: boolean;
  /**
   * Only these roles may call it at all, even to ask: anyone else is turned away before a request reaches the owner
   * (a member can't ask to invite people). Default: every role.
   */
  roles?: readonly MemberRole[];
  /** Surfaces that may offer it. Default: all. */
  surfaces?: readonly Surface[];
  handler: (input: z.infer<I>, env: ToolEnv<Db>) => Promise<z.infer<O>>;
}

export type ToolDef<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType, Db = ToolDb> = Readonly<
  ToolSpec<I, O, Db> & { readOnly: boolean }
>;

const NAME = /^[a-z][a-z0-9_]{1,63}$/;

/** Declares a tool. Validates the declaration once, at load time, and derives readOnly from the action class. */
export function defineTool<I extends z.ZodType, O extends z.ZodType, Db = ToolDb>(spec: ToolSpec<I, O, Db>): ToolDef<I, O, Db> {
  if (!NAME.test(spec.name)) throw new Error(`Tool name must be snake_case: ${spec.name}`);
  if (!spec.description.trim()) throw new Error(`Tool ${spec.name} needs a description`);
  if (typeof spec.estCredits === "number" && spec.estCredits < 0) throw new Error(`Tool ${spec.name}: negative cost`);
  return Object.freeze({ ...spec, readOnly: READ_ONLY_CLASSES.includes(spec.actionClass) });
}

export function estimateCredits<In>(tool: { estCredits: number | ((input: In) => number) }, input: In): number {
  return typeof tool.estCredits === "function" ? tool.estCredits(input) : tool.estCredits;
}

/** The tool table. One instance serves every surface. */
export interface ToolRegistry<Db = ToolDb> {
  get(name: string): ToolDef<z.ZodType, z.ZodType, Db> | undefined;
  /** Tools a caller may see: filtered by surface and, for MCP, by granted scopes. */
  /** forAgent: the list an agent is offered (people-only tools left out). */
  list(filter: { surface: Surface; scopes?: readonly string[]; forAgent?: boolean }): ToolDef<z.ZodType, z.ZodType, Db>[];
}
