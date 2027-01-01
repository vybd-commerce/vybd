import "server-only";
import { and, desc, eq, ilike, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import type { Ctx, MemberRole, SearchHit, Trust, Visibility } from "@/lib/contracts";
import { deleteFile, InvalidStateError, NotFoundError } from "@/lib/core";
import { roleCan } from "@/lib/identity";

/**
 * M2's knowledge store: items, their versions, and full-text search over the current version, cut into passages.
 * Every function runs inside a brand-scoped transaction (row-level security keeps brands apart) and filters by
 * what the viewer may see, the same rule as canSee() in lib/identity. Writes come only from the knowledge tools,
 * through the runner, so policy, approvals and the audit trail apply.
 */

export type KnowledgeKind = "document" | "note";
/** Items here are restricted, brand or shareable; private items are personal memory (M4). */
export type ItemVisibility = Exclude<Visibility, "private">;

export interface ItemSummary {
  id: string;
  kind: KnowledgeKind;
  title: string;
  origin: string | null;
  trust: Trust;
  visibility: ItemVisibility;
  roles: MemberRole[] | null;
  version: number;
  updatedAt: Date;
  /** The newer item that replaces this one; search leaves a replaced item out. */
  replacedBy: string | null;
  /** When to check it again (YYYY-MM-DD). */
  checkBy: string | null;
  /** When its content last changed or someone confirmed it still holds. */
  confirmedAt: Date;
  /** Why it may be out of date, or null when it's current. */
  staleWhy: string | null;
}

export interface ItemFile {
  id: string;
  name: string;
  mime: string;
  size: number;
}

export interface ItemDetail extends ItemSummary {
  text: string;
  /** The uploaded file this item was made from, if any. */
  file: ItemFile | null;
  /** The item that replaces this one, if the viewer may see it ("a newer item" otherwise). */
  replacement: { id: string; title: string } | null;
  /** Items this one replaced. */
  replaces: { id: string; title: string }[];
  /** The version shown (the current one unless an older one was asked for). */
  shownVersion: number;
  versions: { version: number; title: string; authorId: string | null; createdAt: Date }[];
}

export interface NewItem {
  title: string;
  text: string;
  origin?: string | null;
  kind?: KnowledgeKind;
  trust?: Trust;
  visibility?: ItemVisibility;
  roles?: MemberRole[] | null;
  /** An uploaded file (stageFile) this item is made from. */
  fileId?: string;
  /** An existing item this one replaces (a newer price list): the old one stays, but search leaves it out. */
  replaces?: string;
  /** When to check it again, YYYY-MM-DD. */
  checkBy?: string | null;
}

export interface ItemChange {
  baseVersion?: number;
  title?: string;
  text?: string;
  origin?: string | null;
  visibility?: ItemVisibility;
  /** YYYY-MM-DD, or null to clear. */
  checkBy?: string | null;
  /** Someone checked it and it still holds. Clears a check-by date that has passed, unless a new one is given. */
  confirm?: boolean;
  /** The newer item that replaces this one, or null to bring it back into search. */
  replacedBy?: string | null;
}

/**
 * Which source wins, and when it's stale. No model involved: these are rules on stored facts.
 * - A replaced item is out of search; its replacement wins outright.
 * - An item is flagged as possibly out of date once its check-by date has passed, or when no one has changed
 *   or confirmed it for KNOWLEDGE_STALE_AFTER_DAYS. Confirming it, or changing its text, resets that.
 * - Between passages that disagree, the search guidance tells the model: product records win on price, SKU and
 *   stock; then trusted over internal over external; then current over flagged; then the more recently confirmed.
 */
export const KNOWLEDGE_STALE_AFTER_DAYS = 180;
const DAY_MS = 86_400_000;

export function staleWhy(i: { checkBy: string | null; confirmedAt: Date }, now = new Date()): string | null {
  const today = now.toISOString().slice(0, 10);
  if (i.checkBy && i.checkBy <= today) return `Its check-by date, ${i.checkBy}, has passed`;
  const days = Math.floor((now.getTime() - i.confirmedAt.getTime()) / DAY_MS);
  if (days >= KNOWLEDGE_STALE_AFTER_DAYS) return `Not changed or confirmed in ${Math.floor(days / 30)} months`;
  return null;
}

/** Passages of about this many characters: big enough to hold a thought, small enough to cite. */
const CHUNK_CHARS = 1200;
const DEFAULT_LIMIT = 10;
const DEFAULT_BUDGET = 5000;

const approxTokens = (text: string) => Math.ceil(text.length / 4);

/** Splits text into passages on paragraph breaks, packing short paragraphs together and splitting long ones. */
export function chunkText(text: string, size = CHUNK_CHARS): string[] {
  const paras = text
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const out: string[] = [];
  let cur = "";
  const flush = () => {
    if (cur) out.push(cur);
    cur = "";
  };
  for (const p of paras) {
    if (p.length > size) {
      flush();
      // Split long paragraphs at sentence ends where possible.
      let rest = p;
      while (rest.length > size) {
        const cut = rest.lastIndexOf(". ", size);
        const at = cut > size / 2 ? cut + 1 : size;
        out.push(rest.slice(0, at).trim());
        rest = rest.slice(at).trim();
      }
      cur = rest;
    } else if (cur && cur.length + p.length + 2 > size) {
      flush();
      cur = p;
    } else {
      cur = cur ? `${cur}\n\n${p}` : p;
    }
  }
  flush();
  return out;
}

/** The visibility rule as SQL over knowledge_items. Mirrors canSee(); private items never show here. */
export function visibleTo(role: MemberRole): SQL {
  const i = schema.knowledgeItems;
  const restrictedOk = roleCan(role, "view_restricted")
    ? sql`(${i.roles} is null or ${role}::member_role = any(${i.roles}))`
    : sql`(${i.roles} is not null and ${role}::member_role = any(${i.roles}))`;
  return sql`(${i.visibility} in ('brand', 'shareable') or (${i.visibility} = 'restricted' and ${restrictedOk}))`;
}

const summary = {
  id: schema.knowledgeItems.id,
  kind: schema.knowledgeItems.kind,
  title: schema.knowledgeItems.title,
  origin: schema.knowledgeItems.origin,
  trust: schema.knowledgeItems.trust,
  visibility: schema.knowledgeItems.visibility,
  roles: schema.knowledgeItems.roles,
  version: schema.knowledgeItems.version,
  updatedAt: schema.knowledgeItems.updatedAt,
  replacedBy: schema.knowledgeItems.replacedBy,
  checkBy: schema.knowledgeItems.checkBy,
  confirmedAt: schema.knowledgeItems.confirmedAt,
};
const asSummary = (r: unknown): ItemSummary => {
  const row = r as Omit<ItemSummary, "staleWhy">;
  return { ...row, staleWhy: staleWhy(row) };
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
function checkDate(d: string | null | undefined) {
  if (d == null) return d;
  // Round-trips, so 2027-02-30 (which Date would roll into March) is refused.
  const parsed = new Date(`${d}T00:00:00Z`);
  if (!ISO_DATE.test(d) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== d) throw new InvalidStateError(`"${d}" isn't a date. Use YYYY-MM-DD.`);
  return d;
}

/**
 * The item that `itemId` would be replaced by: it must exist for this viewer, be another item, and not be replaced
 * itself (point at the newest one), so replacements never loop.
 */
async function replacementFor(tx: Tx, ctx: Pick<Ctx, "brandId" | "role">, itemId: string | null, newerId: string) {
  if (itemId === newerId) throw new InvalidStateError("An item can't replace itself.");
  const newer = await visibleItem(tx, ctx, newerId).catch((err) => {
    throw err instanceof NotFoundError ? new NotFoundError("The replacing item wasn't found") : err;
  });
  if (newer.replacedBy) throw new InvalidStateError(`"${newer.title}" has itself been replaced. Choose the newest item instead.`);
  return newer;
}

async function writeChunks(tx: Tx, brandId: string, itemId: string, version: number, title: string, text: string) {
  await tx.delete(schema.knowledgeChunks).where(eq(schema.knowledgeChunks.itemId, itemId));
  const parts = chunkText(text);
  if (parts.length) {
    await tx.insert(schema.knowledgeChunks).values(parts.map((t, ordinal) => ({ brandId, itemId, version, ordinal, title, text: t })));
  }
}

/** The item if this viewer may see it, else NotFound: someone else's restricted item looks like a missing one. */
async function visibleItem(tx: Tx, ctx: Pick<Ctx, "brandId" | "role">, itemId: string) {
  const [row] = await tx
    .select(summary)
    .from(schema.knowledgeItems)
    .where(and(eq(schema.knowledgeItems.brandId, ctx.brandId), eq(schema.knowledgeItems.id, itemId), visibleTo(ctx.role)));
  if (!row) throw new NotFoundError("Knowledge item not found");
  return asSummary(row);
}

/** Current items whose title starts with `prefix`, newest first: earlier runs of a tool that names its items that way. */
export async function currentItemsTitled(tx: Tx, ctx: Pick<Ctx, "brandId" | "role">, prefix: string) {
  const K = schema.knowledgeItems;
  const rows = await tx
    .select({ itemId: K.id, title: K.title, updatedAt: K.updatedAt, checkBy: K.checkBy })
    .from(K)
    .where(and(eq(K.brandId, ctx.brandId), ilike(K.title, `${prefix}%`), isNull(K.replacedBy), visibleTo(ctx.role)))
    .orderBy(desc(K.updatedAt))
    .limit(10);
  return rows.map((r) => ({ itemId: r.itemId, title: r.title, updated: r.updatedAt.toISOString().slice(0, 10), checkBy: r.checkBy }));
}

export async function createItem(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId"> & { role?: MemberRole }, item: NewItem, actionId?: string) {
  const title = item.title.trim();
  const text = item.text.trim();
  if (!title || !text) throw new InvalidStateError("A knowledge item needs a title and some text");
  const checkBy = checkDate(item.checkBy) ?? null;
  const viewer = { brandId: ctx.brandId, role: ctx.role ?? ("owner" as const) };
  const old = item.replaces ? await visibleItem(tx, viewer, item.replaces) : null;
  if (old?.replacedBy) throw new InvalidStateError(`"${old.title}" was already replaced. To replace the newer one, choose that instead.`);
  const [row] = await tx
    .insert(schema.knowledgeItems)
    .values({
      brandId: ctx.brandId,
      kind: item.kind ?? "document",
      title,
      origin: item.origin?.trim() || null,
      trust: item.trust ?? "internal",
      visibility: item.visibility ?? "brand",
      roles: item.visibility === "restricted" ? (item.roles ?? null) : null,
      checkBy,
      createdBy: ctx.principalId,
    })
    .returning({ id: schema.knowledgeItems.id });
  if (old) await tx.update(schema.knowledgeItems).set({ replacedBy: row.id }).where(eq(schema.knowledgeItems.id, old.id));
  await tx.insert(schema.knowledgeVersions).values({
    brandId: ctx.brandId,
    itemId: row.id,
    version: 1,
    title,
    text,
    origin: item.origin?.trim() || null,
    authorId: ctx.principalId,
    actionId: actionId ?? null,
  });
  await writeChunks(tx, ctx.brandId, row.id, 1, title, text);
  if (item.fileId) {
    const linked = await tx
      .update(schema.knowledgeFiles)
      .set({ itemId: row.id })
      .where(and(eq(schema.knowledgeFiles.id, item.fileId), isNull(schema.knowledgeFiles.itemId)))
      .returning({ id: schema.knowledgeFiles.id });
    if (!linked.length) throw new InvalidStateError("That uploaded file wasn't found, or already belongs to another item. Upload it again.");
  }
  return { itemId: row.id, version: 1, title, replaced: old ? { itemId: old.id, title: old.title } : null };
}

/** Records an uploaded file before its item exists (the item may wait for the owner's approval). */
export async function stageFile(
  tx: Tx,
  ctx: Pick<Ctx, "brandId" | "principalId">,
  file: { id: string; name: string; mime: string; size: number; sha256: string; storageKey: string; textChars: number },
) {
  // The same upload again restarts a still-staged file's clock, so the sweep (sweepStagedFiles) can't remove it
  // between being staged and being added.
  await tx
    .insert(schema.knowledgeFiles)
    .values({ ...file, brandId: ctx.brandId, createdBy: ctx.principalId })
    .onConflictDoUpdate({ target: schema.knowledgeFiles.id, set: { createdAt: sql`now()` }, setWhere: isNull(schema.knowledgeFiles.itemId) });
  return { fileId: file.id };
}

/** How long a staged upload is kept before the sweep may remove it, if no waiting request refers to it. */
export const STAGED_FILE_GRACE_MS = 60 * 60 * 1000;

/**
 * Removes uploads that never became knowledge: the owner rejected them, or adding them failed. Spans brands, so
 * it runs through a database function (drizzle/0015) that only touches staged files no waiting request refers
 * to. The worker runs it every minute; the bytes are deleted after the rows. Returns what it removed.
 */
export async function sweepStagedFiles(at: Date = new Date(), remove: (key: string) => Promise<void> = deleteFile) {
  const cutoff = new Date(at.getTime() - STAGED_FILE_GRACE_MS);
  const rows = await db.execute<{ brand_id: string; file_id: string; storage_key: string }>(
    sql`select * from sweep_staged_files(${cutoff.toISOString()}::timestamp)`,
  );
  for (const r of rows) await remove(r.storage_key).catch((err) => console.error(`[knowledge] couldn't delete ${r.storage_key}`, err));
  return rows.map((r) => ({ brandId: r.brand_id, fileId: r.file_id, storageKey: r.storage_key }));
}

/** An item's file, for download: only when the viewer may see the item. */
export async function fileForDownload(tx: Tx, ctx: Pick<Ctx, "brandId" | "role">, fileId: string) {
  const [f] = await tx
    .select({ name: schema.knowledgeFiles.name, mime: schema.knowledgeFiles.mime, storageKey: schema.knowledgeFiles.storageKey })
    .from(schema.knowledgeFiles)
    .innerJoin(schema.knowledgeItems, eq(schema.knowledgeItems.id, schema.knowledgeFiles.itemId))
    .where(and(eq(schema.knowledgeFiles.brandId, ctx.brandId), eq(schema.knowledgeFiles.id, fileId), visibleTo(ctx.role)));
  return f ?? null;
}

export async function updateItem(tx: Tx, ctx: Pick<Ctx, "brandId" | "principalId" | "role">, itemId: string, change: ItemChange, actionId?: string) {
  const item = await visibleItem(tx, ctx, itemId);
  // Checked when the edit runs, which for an approved edit can be days after it was proposed.
  if (change.baseVersion !== undefined && change.baseVersion !== item.version) {
    throw new InvalidStateError(`"${item.title}" changed since version ${change.baseVersion} (now version ${item.version}). Read it again and redo the edit.`);
  }
  const [cur] = await tx
    .select({ text: schema.knowledgeVersions.text })
    .from(schema.knowledgeVersions)
    .where(and(eq(schema.knowledgeVersions.itemId, itemId), eq(schema.knowledgeVersions.version, item.version)));
  const title = change.title?.trim() || item.title;
  const text = change.text?.trim() || cur.text;
  const origin = change.origin === undefined ? item.origin : change.origin?.trim() || null;
  const visibility = change.visibility ?? item.visibility;
  const contentChanged = title !== item.title || text !== cur.text || origin !== item.origin;
  const today = new Date().toISOString().slice(0, 10);
  // Confirming clears a check-by date that has passed; a new date, if given, wins.
  let checkBy = change.checkBy === undefined ? item.checkBy : checkDate(change.checkBy);
  if (change.confirm && change.checkBy === undefined && checkBy && checkBy <= today) checkBy = null;
  const replacedBy = change.replacedBy === undefined ? item.replacedBy : change.replacedBy;
  if (replacedBy && replacedBy !== item.replacedBy) await replacementFor(tx, ctx, itemId, replacedBy);
  const confirmed = contentChanged || !!change.confirm;
  const metaChanged = visibility !== item.visibility || checkBy !== item.checkBy || replacedBy !== item.replacedBy;
  if (!contentChanged && !metaChanged && !change.confirm) return { itemId, version: item.version, title, changed: false };

  const version = contentChanged ? item.version + 1 : item.version;
  await tx
    .update(schema.knowledgeItems)
    .set({
      title,
      origin,
      visibility,
      roles: visibility === "restricted" ? item.roles : null,
      version,
      checkBy,
      replacedBy,
      ...(confirmed && { confirmedAt: new Date() }),
      ...((contentChanged || metaChanged) && { updatedAt: new Date() }),
    })
    .where(eq(schema.knowledgeItems.id, itemId));
  if (contentChanged) {
    await tx.insert(schema.knowledgeVersions).values({ brandId: ctx.brandId, itemId, version, title, text, origin, authorId: ctx.principalId, actionId: actionId ?? null });
    await writeChunks(tx, ctx.brandId, itemId, version, title, text);
  }
  return { itemId, version, title, changed: true };
}

/** Deletes the item, its versions, passages and file records. Returns the storage keys of its files to remove. */
export async function deleteItem(tx: Tx, ctx: Pick<Ctx, "brandId" | "role">, itemId: string) {
  const item = await visibleItem(tx, ctx, itemId);
  const files = await tx.select({ key: schema.knowledgeFiles.storageKey }).from(schema.knowledgeFiles).where(eq(schema.knowledgeFiles.itemId, itemId));
  await tx.delete(schema.knowledgeItems).where(eq(schema.knowledgeItems.id, itemId));
  return { itemId, title: item.title, storageKeys: files.map((f) => f.key) };
}

export async function getItem(tx: Tx, ctx: Pick<Ctx, "brandId" | "role">, itemId: string, version?: number): Promise<ItemDetail> {
  const item = await visibleItem(tx, ctx, itemId);
  const versions = await tx
    .select({
      version: schema.knowledgeVersions.version,
      title: schema.knowledgeVersions.title,
      text: schema.knowledgeVersions.text,
      origin: schema.knowledgeVersions.origin,
      authorId: schema.knowledgeVersions.authorId,
      createdAt: schema.knowledgeVersions.createdAt,
    })
    .from(schema.knowledgeVersions)
    .where(eq(schema.knowledgeVersions.itemId, itemId))
    .orderBy(desc(schema.knowledgeVersions.version));
  const shown = versions.find((v) => v.version === (version ?? item.version));
  if (!shown) throw new NotFoundError(`"${item.title}" has no version ${version}`);
  const [file] = await tx
    .select({ id: schema.knowledgeFiles.id, name: schema.knowledgeFiles.name, mime: schema.knowledgeFiles.mime, size: schema.knowledgeFiles.size })
    .from(schema.knowledgeFiles)
    .where(eq(schema.knowledgeFiles.itemId, itemId))
    .limit(1);
  const [newer] = item.replacedBy
    ? await tx
        .select({ id: schema.knowledgeItems.id, title: schema.knowledgeItems.title })
        .from(schema.knowledgeItems)
        .where(and(eq(schema.knowledgeItems.id, item.replacedBy), visibleTo(ctx.role)))
    : [];
  const replaces = await tx
    .select({ id: schema.knowledgeItems.id, title: schema.knowledgeItems.title })
    .from(schema.knowledgeItems)
    .where(and(eq(schema.knowledgeItems.replacedBy, itemId), visibleTo(ctx.role)))
    .orderBy(desc(schema.knowledgeItems.updatedAt));
  return {
    file: file ?? null,
    replacement: item.replacedBy ? (newer ?? { id: item.replacedBy, title: "a newer item" }) : null,
    replaces,
    ...item,
    ...(version !== undefined && { title: shown.title, origin: shown.origin }),
    text: shown.text,
    shownVersion: shown.version,
    versions: versions.map(({ version, title, authorId, createdAt }) => ({ version, title, authorId, createdAt })),
  };
}

/** Items that may be out of date (see staleWhy), as SQL. Replaced items don't count: search no longer uses them. */
function staleSql(now: Date) {
  const i = schema.knowledgeItems;
  const cutoff = new Date(now.getTime() - KNOWLEDGE_STALE_AFTER_DAYS * DAY_MS);
  return sql`(${i.replacedBy} is null and (${i.checkBy} <= ${now.toISOString().slice(0, 10)}::date or ${i.confirmedAt} <= ${cutoff.toISOString()}::timestamp))`;
}

export async function listItems(
  tx: Tx,
  ctx: Pick<Ctx, "brandId" | "role">,
  opts: { limit?: number; offset?: number; onlyStale?: boolean; now?: Date } = {},
) {
  const where = and(eq(schema.knowledgeItems.brandId, ctx.brandId), visibleTo(ctx.role), opts.onlyStale ? staleSql(opts.now ?? new Date()) : undefined);
  const [rows, [{ n }]] = await Promise.all([
    tx
      .select(summary)
      .from(schema.knowledgeItems)
      .where(where)
      .orderBy(desc(schema.knowledgeItems.updatedAt))
      .limit(opts.limit ?? 50)
      .offset(opts.offset ?? 0),
    tx.select({ n: sql<number>`count(*)::int` }).from(schema.knowledgeItems).where(where),
  ]);
  return { items: rows.map(asSummary), total: n };
}

/** How many items this viewer may see are flagged as possibly out of date. */
export async function staleCount(tx: Tx, ctx: Pick<Ctx, "brandId" | "role">, now = new Date()) {
  const [{ n }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.knowledgeItems)
    .where(and(eq(schema.knowledgeItems.brandId, ctx.brandId), visibleTo(ctx.role), staleSql(now)));
  return n;
}

/**
 * Items whose titles share most of their words with `title`: a hint on an approval card that a new item may
 * repeat or replace one the brand already has. Plain word overlap, no model. Replaced items are left out.
 */
export async function similarTitles(tx: Tx, ctx: Pick<Ctx, "brandId" | "role">, title: string, exclude: string[] = []) {
  const words = queryWords(title).filter((w) => w.length > 2);
  if (!words.length) return [];
  const i = schema.knowledgeItems;
  const rows = await tx
    .select({ id: i.id, title: i.title })
    .from(i)
    .where(
      and(
        eq(i.brandId, ctx.brandId),
        visibleTo(ctx.role),
        isNull(i.replacedBy),
        sql`to_tsvector('english', ${i.title}) @@ to_tsquery('english', ${words.join(" | ")})`,
      ),
    )
    .limit(200);
  const mine = new Set(words);
  return rows
    .filter((r) => !exclude.includes(r.id))
    .map((r) => {
      const theirs = new Set(queryWords(r.title).filter((w) => w.length > 2));
      const shared = [...mine].filter((w) => theirs.has(w)).length;
      return { ...r, overlap: shared / Math.max(1, Math.min(mine.size, theirs.size)), shared };
    })
    .filter((r) => r.shared >= Math.min(2, mine.size) && r.overlap >= 0.6)
    .sort((a, b) => b.overlap - a.overlap)
    .slice(0, 3)
    .map(({ id, title }) => ({ id, title }));
}

/** Words to search for, as an OR query: an item matching more of them ranks higher (ts_rank_cd). */
function queryWords(query: string) {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter((w) => w.length > 1))].slice(0, 32);
}

/** Any of the words (the broad search). Null when the query has no searchable words. */
export function toTsQuery(query: string): string | null {
  const words = queryWords(query);
  return words.length ? words.join(" | ") : null;
}

/** Passages scored per search at most (plus title matches): bounds a query that matches nearly everything. */
const SCORE_CAP = 1000;

type PassageRow = {
  item_id: string;
  version: number;
  ordinal: number;
  text: string;
  title: string;
  kind: ItemSummary["kind"];
  origin: string | null;
  trust: ItemSummary["trust"];
  visibility: ItemVisibility;
  updated_at: Date | string;
  score: number;
  /** The passage contains every word searched for. */
  matched_all: boolean;
  confirmed_at: Date | string;
  check_by: Date | string | null;
};

/** A date column read through a raw query (the driver may hand back a Date) as YYYY-MM-DD. */
const dateOnly = (d: Date | string | null) => (d == null ? null : d instanceof Date ? d.toISOString().slice(0, 10) : d.slice(0, 10));

export type KnowledgeHit = SearchHit & {
  origin: string | null;
  passage: number;
  /** The item's last change: lets a reader prefer the newer of two that disagree. */
  updatedAt: Date;
  /** True when the passage contains every word searched for; false when only some. */
  matchedAll: boolean;
  /** When its item last changed or was confirmed. */
  confirmedAt: Date;
  /** Why it may be out of date, or null. */
  staleWhy: string | null;
};

/**
 * Full-text search over the current version of every item this viewer may see. Returns the best passage per
 * item, with a citation, best first, fitted to the token budget. Ties go to the more trusted, more recently
 * confirmed item. Items replaced by a newer one are left out.
 */
export async function searchItems(
  tx: Tx,
  ctx: Pick<Ctx, "brandId" | "role">,
  query: string,
  opts: { limit?: number; budgetTokens?: number } = {},
): Promise<KnowledgeHit[]> {
  const words = queryWords(query);
  if (!words.length) return [];
  const sees = roleCan(ctx.role, "view_restricted");
  // In the database: search_knowledge_passages (drizzle/0014) applies the brand and visibility rules and can use
  // the full-text index, which row-level security would otherwise prevent. One query: passages with every word
  // come first, passages with only some of them fill what's left, so fewer half-matches reach the model.
  const rows = (await tx.execute(sql`
    select * from search_knowledge_passages(
      to_tsquery('english', ${words.join(" & ")}), to_tsquery('english', ${words.join(" | ")}),
      to_tsquery('english', ${words.map((w) => `${w}:A`).join(" | ")}),
      ${ctx.role}::member_role, ${sees}, ${SCORE_CAP}, 100)`)) as unknown as PassageRow[];

  const hits: KnowledgeHit[] = [];
  const seen = new Set<string>();
  let budget = opts.budgetTokens ?? DEFAULT_BUDGET;
  for (const r of rows) {
    if (hits.length >= (opts.limit ?? DEFAULT_LIMIT)) break;
    if (seen.has(r.item_id)) continue;
    const cost = approxTokens(r.text);
    if (cost > budget) continue;
    budget -= cost;
    seen.add(r.item_id);
    hits.push({
      text: r.text,
      trust: r.trust,
      visibility: r.visibility,
      score: Number(r.score),
      origin: r.origin,
      passage: r.ordinal,
      updatedAt: new Date(r.updated_at),
      matchedAll: r.matched_all,
      confirmedAt: new Date(r.confirmed_at),
      staleWhy: staleWhy({ checkBy: dateOnly(r.check_by), confirmedAt: new Date(r.confirmed_at) }),
      citation: { itemId: r.item_id, title: r.title, source: r.kind, version: r.version },
    });
  }
  return hits;
}

/** Titles for a set of item ids the viewer may see, for approval cards and activity. */
export async function titlesOf(tx: Tx, ctx: Pick<Ctx, "brandId" | "role">, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const rows = await tx
    .select({ id: schema.knowledgeItems.id, title: schema.knowledgeItems.title })
    .from(schema.knowledgeItems)
    .where(and(eq(schema.knowledgeItems.brandId, ctx.brandId), inArray(schema.knowledgeItems.id, ids), visibleTo(ctx.role)));
  return new Map(rows.map((r) => [r.id, r.title]));
}
