import "server-only";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import type { BeliefKind, Ctx } from "@/lib/contracts";
import { InvalidStateError, NotFoundError } from "@/lib/core";
import { parseMoneyCents, RULE_CHECK, type RuleCheck } from "./rules";

/**
 * The beliefs editor's store: the brand's voice, values and rules, each versioned. A rule can carry a check that
 * policy enforces (price floor, banned suppliers); without one it guides agents but blocks nothing. Beliefs are
 * turned off rather than deleted, so a loosened or dropped rule always stays in the history and can be put back.
 */

export const BELIEF_KINDS = ["voice", "value", "rule"] as const;
export const MAX_BELIEF_CHARS = 500;
const MAX_BANNED_NAMES = 50;

/** How a rule is enforced, as people and agents write it: a price in money, supplier names. */
export type EnforceInput = { type: "price_floor"; minPrice: string | number } | { type: "banned_supplier"; names: string[] } | { type: "banned_words"; words: string[] };

export interface BeliefInput {
  kind: BeliefKind;
  text: string;
  /** Rules only. null or absent: guides agents, blocks nothing. */
  enforce?: EnforceInput | null;
}

export interface Belief {
  id: string;
  kind: BeliefKind;
  text: string;
  check: RuleCheck | null;
  active: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export function normalizeBelief(input: BeliefInput): { kind: BeliefKind; text: string; check: RuleCheck | null } {
  if (!BELIEF_KINDS.includes(input.kind)) throw new Error(`A belief is a voice, a value or a rule, not "${String(input.kind)}".`);
  const text = String(input.text ?? "").replace(/\s+/g, " ").trim();
  if (!text) throw new Error("Write the belief in a sentence.");
  if (text.length > MAX_BELIEF_CHARS) throw new Error(`Keep a belief under ${MAX_BELIEF_CHARS} characters; split it into two if it says two things.`);
  if (!input.enforce) return { kind: input.kind, text, check: null };
  if (input.kind !== "rule") throw new Error("Only rules can be enforced; voice and values guide agents.");
  return { kind: input.kind, text, check: checkOf(input.enforce) };
}

function checkOf(e: EnforceInput): RuleCheck {
  if (e.type === "price_floor") {
    const cents = parseMoneyCents(e.minPrice);
    if (cents === null || cents <= 0) throw new Error(`The price floor needs an amount above zero, like 30.00, not "${String(e.minPrice)}".`);
    return RULE_CHECK.parse({ type: "price_floor", minCents: cents });
  }
  if (e.type === "banned_supplier") {
    const seen = new Set<string>();
    const names = (e.names ?? [])
      .map((n) => String(n).replace(/\s+/g, " ").trim())
      .filter((n) => n && !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()));
    if (!names.length) throw new Error("Name at least one banned supplier.");
    if (names.length > MAX_BANNED_NAMES) throw new Error(`At most ${MAX_BANNED_NAMES} names in one rule.`);
    if (names.some((n) => n.length > 200)) throw new Error("A supplier name is at most 200 characters.");
    return RULE_CHECK.parse({ type: "banned_supplier", names });
  }
  if (e.type === "banned_words") {
    const seen = new Set<string>();
    const words = (e.words ?? [])
      .map((n) => String(n).replace(/\s+/g, " ").trim())
      .filter((n) => n && !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()));
    if (!words.length) throw new Error("List at least one word or phrase.");
    if (words.length > MAX_BANNED_NAMES) throw new Error(`At most ${MAX_BANNED_NAMES} words in one rule.`);
    if (words.some((n) => n.length > 60)) throw new Error("A banned word or phrase is at most 60 characters.");
    return RULE_CHECK.parse({ type: "banned_words", words });
  }
  throw new Error(`Rules can be enforced as a price floor, a banned-supplier list or banned words, not "${String((e as { type: unknown }).type)}".`);
}

/** The enforce input that gives back this check (for editors and for cards). */
export function enforceOf(check: RuleCheck | null): EnforceInput | null {
  if (!check) return null;
  if (check.type === "price_floor") return { type: "price_floor", minPrice: (check.minCents / 100).toFixed(2) };
  return check.type === "banned_supplier" ? { type: "banned_supplier", names: check.names } : { type: "banned_words", words: check.words };
}

/** One line saying what a check does, for pages and cards. */
export function describeCheck(check: RuleCheck | null): string | null {
  if (!check) return null;
  if (check.type === "price_floor") return `Blocks any price under ${(check.minCents / 100).toFixed(2)}`;
  if (check.type === "banned_supplier") return `Blocks these suppliers: ${check.names.join(", ")}`;
  return `Blocks these words in products and the brief, and flags them in copy: ${check.words.join(", ")}`;
}

function rowToBelief(r: typeof schema.beliefs.$inferSelect): Belief {
  const check = r.check ? RULE_CHECK.safeParse(r.check) : null;
  return {
    id: r.id,
    kind: r.kind,
    text: r.text,
    check: check?.success ? check.data : null,
    active: r.active,
    version: r.version,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

async function row(tx: Tx, brandId: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundError("Belief not found");
  const [r] = await tx.select().from(schema.beliefs).where(and(eq(schema.beliefs.brandId, brandId), eq(schema.beliefs.id, id)));
  if (!r) throw new NotFoundError("Belief not found");
  return r;
}

export async function listBeliefs(tx: Tx, brandId: string, opts: { includeOff?: boolean } = {}): Promise<Belief[]> {
  const rows = await tx
    .select()
    .from(schema.beliefs)
    .where(and(eq(schema.beliefs.brandId, brandId), opts.includeOff ? undefined : eq(schema.beliefs.active, true)))
    .orderBy(sql`case ${schema.beliefs.kind} when 'voice' then 1 when 'value' then 2 else 3 end`, asc(schema.beliefs.createdAt));
  return rows.map(rowToBelief);
}

export async function getBelief(tx: Tx, brandId: string, id: string): Promise<Belief> {
  return rowToBelief(await row(tx, brandId, id));
}

/** Every version, newest first, with who made it: the page shows them and a card can compare with any. */
export async function beliefVersions(tx: Tx, beliefId: string) {
  const rows = await tx
    .select({
      version: schema.beliefVersions.version,
      kind: schema.beliefVersions.kind,
      text: schema.beliefVersions.text,
      check: schema.beliefVersions.check,
      active: schema.beliefVersions.active,
      createdAt: schema.beliefVersions.createdAt,
      authorName: sql<string | null>`coalesce(${schema.users.name}, ${schema.users.email})`,
    })
    .from(schema.beliefVersions)
    .leftJoin(schema.users, eq(schema.users.id, schema.beliefVersions.authorId))
    .where(eq(schema.beliefVersions.beliefId, beliefId))
    .orderBy(desc(schema.beliefVersions.version));
  return rows.map((r) => {
    const check = r.check ? RULE_CHECK.safeParse(r.check) : null;
    return { ...r, check: check?.success ? check.data : null };
  });
}

async function record(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId">, b: Pick<Belief, "id" | "version" | "kind" | "text" | "check" | "active">, actionId?: string) {
  await tx.insert(schema.beliefVersions).values({
    brandId: ctx.brandId,
    beliefId: b.id,
    version: b.version,
    kind: b.kind,
    text: b.text,
    check: b.check,
    active: b.active,
    authorId: ctx.principalId,
    actionId: actionId ?? null,
  });
}

async function assertNotDuplicate(tx: Tx, brandId: string, kind: BeliefKind, text: string, except?: string) {
  const [dup] = await tx
    .select({ id: schema.beliefs.id })
    .from(schema.beliefs)
    .where(
      and(
        eq(schema.beliefs.brandId, brandId),
        eq(schema.beliefs.kind, kind),
        eq(schema.beliefs.active, true),
        sql`lower(${schema.beliefs.text}) = lower(${text})`,
        except ? sql`${schema.beliefs.id} <> ${except}` : undefined,
      ),
    );
  if (dup) throw new InvalidStateError(`The brand already has this ${kind}: "${text}".`);
}

export async function createBelief(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId">, input: BeliefInput, actionId?: string) {
  const n = normalizeBelief(input);
  await assertNotDuplicate(tx, ctx.brandId, n.kind, n.text);
  const [r] = await tx
    .insert(schema.beliefs)
    .values({ brandId: ctx.brandId, kind: n.kind, text: n.text, check: n.check, createdBy: ctx.principalId })
    .returning();
  await record(tx, ctx, rowToBelief(r), actionId);
  return { beliefId: r.id, kind: n.kind, text: n.text, version: 1 };
}

export interface BeliefUpdate {
  baseVersion?: number;
  kind?: BeliefKind;
  text?: string;
  /** Rules only. Absent: keep it as it is; null: stop enforcing. */
  enforce?: EnforceInput | null;
  /** false turns it off (kept with its history, no longer shown to agents or enforced); true turns it back on. */
  active?: boolean;
}

/** Applies the fields sent; the rest stay. A new version only when something changes. */
export async function updateBelief(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId">, id: string, input: BeliefUpdate, actionId?: string) {
  const cur = rowToBelief(await row(tx, ctx.brandId, id));
  if (input.baseVersion !== undefined && input.baseVersion !== cur.version) {
    throw new InvalidStateError(`This belief changed since version ${input.baseVersion} (now version ${cur.version}). Read it again and redo the edit.`);
  }
  const kind = input.kind ?? cur.kind;
  const n = normalizeBelief({
    kind,
    text: input.text ?? cur.text,
    // A rule that becomes a voice or value drops its check unless one is sent (which is then refused).
    enforce: input.enforce !== undefined ? input.enforce : kind === "rule" ? enforceOf(cur.check) : null,
  });
  const active = input.active ?? cur.active;
  if (n.kind === cur.kind && n.text === cur.text && JSON.stringify(n.check) === JSON.stringify(cur.check) && active === cur.active) {
    return { beliefId: id, version: cur.version, changed: false, active };
  }
  if (active) await assertNotDuplicate(tx, ctx.brandId, n.kind, n.text, id);
  const version = cur.version + 1;
  await tx
    .update(schema.beliefs)
    .set({ kind: n.kind, text: n.text, check: n.check, active, version, updatedAt: new Date() })
    .where(eq(schema.beliefs.id, id));
  await record(tx, ctx, { id, version, ...n, active }, actionId);
  return { beliefId: id, version, changed: true, active };
}

/** Product variants priced under a floor today: a new or raised price floor blocks their next edit until fixed. */
export async function pricedUnder(tx: Tx, brandId: string, minCents: number) {
  return tx
    .select({ productId: schema.products.id, product: schema.products.title, variant: schema.productVariants.title, price: schema.productVariants.price })
    .from(schema.productVariants)
    .innerJoin(schema.products, eq(schema.products.id, schema.productVariants.productId))
    .where(and(eq(schema.productVariants.brandId, brandId), sql`${schema.productVariants.price} * 100 < ${minCents}`))
    .orderBy(asc(schema.products.title), asc(schema.productVariants.position))
    .limit(50);
}

/** Suppliers on record whose name a banned list would cover: they stay, but can't be renamed to or linked again. */
export async function suppliersNamed(tx: Tx, brandId: string, names: string[]) {
  if (!names.length) return [];
  return tx
    .select({ id: schema.suppliers.id, name: schema.suppliers.name })
    .from(schema.suppliers)
    .where(and(eq(schema.suppliers.brandId, brandId), sql`lower(${schema.suppliers.name}) in (${sql.join(names.map((n) => sql`${n.toLowerCase()}`), sql`, `)})`));
}
