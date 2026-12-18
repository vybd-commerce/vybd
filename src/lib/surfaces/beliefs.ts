import "server-only";
import type { Tx } from "@/db";
import type { ApprovalItem, BeliefKind, Ctx } from "@/lib/contracts";
import { NotFoundError, withBrand } from "@/lib/core";
import { roleCan } from "@/lib/identity";
import {
  enforceOf,
  beliefVersions,
  describeCheck,
  getBelief,
  listBeliefs,
  normalizeBelief,
  pricedUnder,
  suppliersNamed,
  type Belief,
  type BeliefInput,
  type RuleCheck,
} from "@/lib/policy";

/** The beliefs pages' data and their approval cards. Everyone in the brand reads beliefs; only the owner changes them directly. */

const scope = (ctx: Ctx) => ({ brandId: ctx.brandId, userId: ctx.principalId });

export const BELIEF_KIND_NAMES: Record<BeliefKind, string> = { voice: "Voice", value: "Value", rule: "Rule" };

export async function beliefsView(ctx: Ctx) {
  return withBrand(scope(ctx), async (tx) => {
    const all = await listBeliefs(tx, ctx.brandId, { includeOff: true });
    return {
      on: all.filter((b) => b.active),
      off: all.filter((b) => !b.active),
      appliesDirectly: roleCan(ctx.role, "edit_beliefs"),
    };
  });
}

export async function beliefView(ctx: Ctx, id: string) {
  return withBrand(scope(ctx), async (tx) => {
    try {
      const belief = await getBelief(tx, ctx.brandId, id);
      return { belief, versions: await beliefVersions(tx, id), appliesDirectly: roleCan(ctx.role, "edit_beliefs") };
    } catch (err) {
      if (err instanceof NotFoundError) return null;
      throw err;
    }
  });
}

export type BeliefCard =
  | { kind: "add"; beliefKind: BeliefKind; text: string; enforced: string | null; effects: string[] }
  | { kind: "update"; title: string; baseVersion: number | null; changes: { label: string; from: string | null; to: string | null }[]; effects: string[] }
  | { kind: "missing" };

const money = (cents: number) => (cents / 100).toFixed(2);

/**
 * What a rule change would do beyond its words, so the owner sees it before approving: records a new or tighter
 * rule would catch today, and protection a looser rule takes away.
 */
async function effectsOf(tx: Tx, brandId: string, before: { check: RuleCheck | null; active: boolean } | null, after: { check: RuleCheck | null; active: boolean }) {
  const effects: string[] = [];
  const was = before?.active ? before.check : null;
  const now = after.active ? after.check : null;
  if (now?.type === "price_floor" && !(was?.type === "price_floor" && was.minCents >= now.minCents)) {
    const under = await pricedUnder(tx, brandId, now.minCents);
    for (const v of under.slice(0, 5)) {
      effects.push(`${v.product}${v.variant === "Default" ? "" : ` (${v.variant})`} is priced ${v.price}: the product can't be saved until that price is at least ${money(now.minCents)}.`);
    }
    if (under.length > 5) effects.push(`…and ${under.length - 5} more variants priced under ${money(now.minCents)}.`);
  }
  if (now?.type === "banned_supplier") {
    const old = new Set(was?.type === "banned_supplier" ? was.names.map((n) => n.toLowerCase()) : []);
    const added = now.names.filter((n) => !old.has(n.toLowerCase()));
    for (const s of await suppliersNamed(tx, brandId, added)) {
      effects.push(`${s.name} is on your supplier list: products can't be linked to it, and products linked to it now can't be saved until the link is removed.`);
    }
  }
  if (was && JSON.stringify(was) !== JSON.stringify(now)) {
    const lost =
      was.type === "price_floor"
        ? now?.type === "price_floor" && now.minCents >= was.minCents
          ? null
          : now?.type === "price_floor"
            ? `The price floor drops from ${money(was.minCents)} to ${money(now.minCents)}.`
            : `Prices under ${money(was.minCents)} will no longer be blocked.`
        : was.type === "banned_supplier"
          ? (() => {
              const keep = new Set(now?.type === "banned_supplier" ? now.names.map((n) => n.toLowerCase()) : []);
              const freed = was.names.filter((n) => !keep.has(n.toLowerCase()));
              return freed.length ? `${freed.join(", ")} will no longer be blocked as a supplier.` : null;
            })()
          : (() => {
              const keep = new Set(now?.type === "banned_words" ? now.words.map((n) => n.toLowerCase()) : []);
              const freed = was.words.filter((n) => !keep.has(n.toLowerCase()));
              return freed.length ? `${freed.map((w) => `"${w}"`).join(", ")} will no longer be blocked.` : null;
            })();
    if (lost) effects.unshift(`Less protection: ${lost}`);
  }
  return effects;
}

const TOOLS = new Set(["add_belief", "update_belief"]);

export async function beliefCardOf(tx: Tx, ctx: Ctx, i: Pick<ApprovalItem, "tool" | "input">): Promise<BeliefCard | null> {
  if (!TOOLS.has(i.tool)) return null;
  const input = i.input as Record<string, unknown>;
  if (i.tool === "add_belief") {
    try {
      const n = normalizeBelief(input as unknown as BeliefInput);
      return { kind: "add", beliefKind: n.kind, text: n.text, enforced: describeCheck(n.check), effects: await effectsOf(tx, ctx.brandId, null, { check: n.check, active: true }) };
    } catch (err) {
      return { kind: "add", beliefKind: "rule", text: String(input.text ?? ""), enforced: null, effects: [`This request isn't valid: ${(err as Error).message}`] };
    }
  }
  let cur: Belief;
  try {
    cur = await getBelief(tx, ctx.brandId, String(input.beliefId));
  } catch (err) {
    if (err instanceof NotFoundError) return { kind: "missing" };
    throw err;
  }
  const baseVersion = typeof input.baseVersion === "number" ? input.baseVersion : null;
  let n;
  try {
    const kind = (input.kind as BeliefKind | undefined) ?? cur.kind;
    n = normalizeBelief({
      kind,
      text: typeof input.text === "string" ? input.text : cur.text,
      enforce:
        input.enforce !== undefined
          ? (input.enforce as BeliefInput["enforce"])
          : kind === "rule" && cur.check
            ? cur.check.type === "price_floor"
              ? { type: "price_floor", minPrice: money(cur.check.minCents) }
              : enforceOf(cur.check)
            : null,
    });
  } catch (err) {
    return { kind: "update", title: cur.text, baseVersion, changes: [{ label: "Problem", from: null, to: `This change isn't valid: ${(err as Error).message}` }], effects: [] };
  }
  const active = typeof input.active === "boolean" ? input.active : cur.active;
  const changes = [
    { label: "Kind", from: BELIEF_KIND_NAMES[cur.kind], to: BELIEF_KIND_NAMES[n.kind] },
    { label: "Words", from: cur.text, to: n.text },
    { label: "Enforced", from: describeCheck(cur.check), to: describeCheck(n.check) },
    { label: "Status", from: cur.active ? "On" : "Off", to: active ? "On" : "Off" },
  ].filter((c) => c.from !== c.to);
  return { kind: "update", title: cur.text, baseVersion, changes, effects: await effectsOf(tx, ctx.brandId, cur, { check: n.check, active }) };
}
