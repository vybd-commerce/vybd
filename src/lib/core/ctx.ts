import type { Ctx, MemberRole, Surface } from "@/lib/contracts";

/** A Ctx for a person acting directly (web or MCP), not inside a run. The runtime builds run contexts. */
export function personCtx(a: { brandId: string; userId: string; role: MemberRole; surface: Surface; scopes?: readonly string[] }): Ctx {
  const ctx: Ctx = {
    brandId: a.brandId,
    principalId: a.userId,
    role: a.role,
    actor: { kind: "person", id: a.userId },
    surface: a.surface,
    scopes: a.scopes,
    depth: 0,
    tainted: false,
  };
  return Object.freeze(ctx);
}

/** The same principal, with an agent (or automation) executing for them, as in a run. Its writes follow the brand's modes. */
export function agentCtx(person: Ctx, agentId: string): Ctx {
  return Object.freeze({ ...person, actor: { kind: "agent" as const, id: agentId } });
}
