import "server-only";
import { and, count, desc, eq, isNotNull, or, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { NotFoundError } from "@/lib/core";
import { listBeliefs } from "@/lib/policy";
import { checkCopy, DRAFT_KEEP_DAYS, type CopyChannel, type CopyRules } from "./checks";

/**
 * Copy drafts. Row-level security (migration 0027) shows a draft only to its author until they share it, and lets
 * only the author change it, so every function here runs as the caller.
 */

type Me = Pick<Ctx, "brandId" | "principalId">;
export type DraftRow = typeof schema.drafts.$inferSelect;

/** What copy is checked against: the hard rules and the prices active products sell at. */
export async function copyRules(tx: Tx, brandId: string): Promise<CopyRules> {
  const rules = (await listBeliefs(tx, brandId)).filter((b) => b.kind === "rule" && b.check);
  const floors = rules.flatMap((r) => (r.check?.type === "price_floor" ? [r.check.minCents] : []));
  const prices = await tx
    .selectDistinct({ price: schema.productVariants.price })
    .from(schema.productVariants)
    .innerJoin(schema.products, eq(schema.products.id, schema.productVariants.productId))
    .where(and(eq(schema.productVariants.brandId, brandId), eq(schema.products.status, "active")));
  return {
    minCents: floors.length ? Math.max(...floors) : null,
    bannedWords: rules.flatMap((r) => (r.check?.type === "banned_words" ? r.check.words : [])),
    bannedSuppliers: rules.flatMap((r) => (r.check?.type === "banned_supplier" ? r.check.names : [])),
    productPrices: prices.map((p) => Math.round(Number(p.price) * 100)),
  };
}

/** What Claude writes with: the voice, the rules, and the products with their prices (no costs). */
export async function copyContext(tx: Tx, brandId: string) {
  const beliefs = await listBeliefs(tx, brandId);
  const products = await tx
    .select({ title: schema.products.title, variant: schema.productVariants.title, price: schema.productVariants.price })
    .from(schema.productVariants)
    .innerJoin(schema.products, eq(schema.products.id, schema.productVariants.productId))
    .where(and(eq(schema.productVariants.brandId, brandId), eq(schema.products.status, "active")))
    .orderBy(schema.products.title, schema.productVariants.position)
    .limit(40);
  return {
    voice: beliefs.filter((b) => b.kind !== "rule").map((b) => b.text),
    rules: beliefs.filter((b) => b.kind === "rule").map((b) => b.text),
    products: products.map((p) => `${p.title}${p.variant && p.variant !== "Default" ? `, ${p.variant}` : ""}: $${Number(p.price).toFixed(2).replace(/\.00$/, "")}`),
  };
}

async function myDraft(tx: Tx, ctx: Me, id: string) {
  const [d] = await tx.select().from(schema.drafts).where(and(eq(schema.drafts.id, id), eq(schema.drafts.brandId, ctx.brandId), eq(schema.drafts.userId, ctx.principalId)));
  if (!d) throw new NotFoundError("No draft of yours with that id");
  return d;
}

export interface DraftInput {
  draftId?: string;
  channel: CopyChannel;
  title?: string | null;
  body: string;
  purpose?: string | null;
}

/** Saves a new draft, or a new text for one of the caller's own. Returns its id and how it checks now. */
export async function saveDraft(tx: Tx, ctx: Me & Pick<Ctx, "actor">, input: DraftInput) {
  const values = { channel: input.channel, title: input.title?.trim() || null, body: input.body.trim(), purpose: input.purpose?.trim() || null };
  let id: string;
  if (input.draftId) {
    await myDraft(tx, ctx, input.draftId);
    await tx.update(schema.drafts).set({ ...values, updatedAt: new Date() }).where(eq(schema.drafts.id, input.draftId));
    id = input.draftId;
  } else {
    const savedBy = ctx.actor.kind === "person" ? ("person" as const) : ("agent" as const);
    [{ id }] = await tx.insert(schema.drafts).values({ brandId: ctx.brandId, userId: ctx.principalId, savedBy, ...values }).returning({ id: schema.drafts.id });
  }
  return { draftId: id, ...checkCopy(input.channel, values, await copyRules(tx, ctx.brandId)) };
}

/** The caller's drafts and the team's shared ones, newest first, each checked against today's rules. */
export async function listDrafts(tx: Tx, ctx: Me, opts: { channel?: CopyChannel; mineOnly?: boolean; limit?: number; offset?: number } = {}) {
  const where = and(
    eq(schema.drafts.brandId, ctx.brandId),
    opts.mineOnly ? eq(schema.drafts.userId, ctx.principalId) : or(eq(schema.drafts.userId, ctx.principalId), isNotNull(schema.drafts.sharedAt)),
    opts.channel ? eq(schema.drafts.channel, opts.channel) : undefined,
  );
  const [{ total }] = await tx.select({ total: count() }).from(schema.drafts).where(where);
  const rows = await tx
    .select()
    .from(schema.drafts)
    .where(where)
    .orderBy(desc(schema.drafts.updatedAt))
    .limit(opts.limit ?? 50)
    .offset(opts.offset ?? 0);
  const rules = await copyRules(tx, ctx.brandId);
  return {
    total,
    drafts: rows.map((d) => ({ ...d, mine: d.userId === ctx.principalId, check: checkCopy(d.channel as CopyChannel, d, rules) })),
  };
}

export async function getDraft(tx: Tx, ctx: Me, id: string) {
  const [d] = await tx.select().from(schema.drafts).where(and(eq(schema.drafts.id, id), eq(schema.drafts.brandId, ctx.brandId)));
  if (!d) throw new NotFoundError("No draft with that id");
  return { ...d, check: checkCopy(d.channel as CopyChannel, d, await copyRules(tx, ctx.brandId)) };
}

export async function shareDraft(tx: Tx, ctx: Me, id: string, shared: boolean) {
  const d = await myDraft(tx, ctx, id);
  if (Boolean(d.sharedAt) === shared) return { shared, changed: false };
  // Sharing isn't an edit: it leaves updatedAt alone.
  await tx.update(schema.drafts).set({ sharedAt: shared ? new Date() : null }).where(eq(schema.drafts.id, id));
  return { shared, changed: true };
}

export async function deleteDraft(tx: Tx, ctx: Me, id: string) {
  await myDraft(tx, ctx, id);
  await tx.delete(schema.drafts).where(eq(schema.drafts.id, id));
  return { deleted: true };
}

/** The worker's clean-up (see sweep_drafts in migration 0027). */
export async function sweepDrafts(at: Date = new Date()) {
  const rows = await db.execute<{ brand_id: string; removed: number }>(sql`select * from sweep_drafts(${at.toISOString()}::timestamp, ${DRAFT_KEEP_DAYS})`);
  return rows.map((r) => ({ brandId: r.brand_id, removed: Number(r.removed) }));
}
