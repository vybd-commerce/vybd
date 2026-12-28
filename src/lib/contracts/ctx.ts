/**
 * Shared vocabulary and the Ctx passed to every service, tool and run (system-main rule 5).
 * Contracts are plain TypeScript: no database, no framework imports. The schema builds its enums from these lists.
 */

export const SURFACES = ["web", "mcp", "worker", "slack"] as const;
export type Surface = (typeof SURFACES)[number];

export const ACTOR_KINDS = ["person", "agent", "operator", "system"] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];
export type Actor = { kind: ActorKind; id: string };

export const MEMBER_ROLES = ["owner", "admin", "member"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

/** Strictest first. A thing made from several inputs gets the strictest of their levels (rule 7). */
export const VISIBILITIES = ["private", "restricted", "brand", "shareable"] as const;
export type Visibility = (typeof VISIBILITIES)[number];

/** How far to trust a piece of context. External content taints a run (see Ctx.tainted). */
export const TRUST_LEVELS = ["trusted", "internal", "external"] as const;
export type Trust = (typeof TRUST_LEVELS)[number];

/**
 * Who is acting, for whom, in which brand. Immutable: the runtime derives a new Ctx when a run is tainted
 * or a task is delegated. No agent ever has more access than its principal.
 */
export interface Ctx {
  readonly brandId: string;
  /** The accountable human: the requester, or the schedule's owner. */
  readonly principalId: string;
  /** The principal's role in this brand. Bounds what any agent acting for them can see or do. */
  readonly role: MemberRole;
  /** Who is executing right now: the person, their agent, an operator or the system. */
  readonly actor: Actor;
  readonly surface: Surface;
  /** OAuth scopes granted to an MCP client. Undefined for first-party surfaces. */
  readonly scopes?: readonly string[];
  readonly runId?: string;
  /** The conversation a run belongs to, for grouping traces. Set by the runtime. */
  readonly conversationId?: string;
  /** Delegation depth; the runtime stops at 3. */
  readonly depth: number;
  /** True once the run has read external content. Set only by the runtime (M4). Writes then go to ask. */
  readonly tainted: boolean;
}

export const MAX_DELEGATION_DEPTH = 3;

/** Every brand starts with these lanes (migrations 0036 and 0037 gave existing brands the same). */
export const DEFAULT_LANES = [
  { key: "positioning", title: "Positioning" },
  { key: "research", title: "Research" },
  { key: "product", title: "Product" },
  { key: "sourcing", title: "Sourcing" },
  { key: "marketing", title: "Marketing" },
  { key: "sales", title: "Sales" },
  { key: "operations", title: "Operations" },
] as const;

/** The strictest visibility of the inputs. With no inputs, "brand". */
export function strictest(levels: Iterable<Visibility>): Visibility {
  let rank = -1;
  for (const v of levels) {
    const r = VISIBILITIES.indexOf(v);
    rank = rank === -1 ? r : Math.min(rank, r);
  }
  return rank === -1 ? "brand" : VISIBILITIES[rank];
}
