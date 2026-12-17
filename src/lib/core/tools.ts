import type { z } from "zod";
import type { Tx } from "@/db";
import { defineTool, type Surface, type ToolDef, type ToolRegistry, type ToolSpec } from "@/lib/contracts";

/** A tool whose handler gets the brand-scoped transaction. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AppTool = ToolDef<any, any, Tx>;

/** defineTool() with the handler's db typed as our transaction. */
export function appTool<I extends z.ZodType, O extends z.ZodType>(spec: ToolSpec<I, O, Tx>) {
  return defineTool<I, O, Tx>(spec);
}

/** Tools available to a caller: MCP callers see only what their scopes unlock; MCP with no scopes sees nothing. */
export function visibleTo(tool: AppTool, filter: { surface: Surface; scopes?: readonly string[]; forAgent?: boolean }) {
  if (tool.surfaces && !tool.surfaces.includes(filter.surface)) return false;
  if (tool.peopleOnly && (filter.forAgent || filter.surface === "mcp")) return false;
  if (filter.surface === "mcp") return Boolean(filter.scopes?.includes(tool.scope));
  return filter.scopes ? filter.scopes.includes(tool.scope) : true;
}

/** The one tool table. Names are unique. */
export function createRegistry(tools: readonly AppTool[]): ToolRegistry<Tx> {
  const byName = new Map<string, AppTool>();
  for (const t of tools) {
    if (byName.has(t.name)) throw new Error(`Duplicate tool name: ${t.name}`);
    byName.set(t.name, t);
  }
  return {
    get: (name) => byName.get(name),
    list: (filter) => [...byName.values()].filter((t) => visibleTo(t, filter)),
  };
}
