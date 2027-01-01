import "server-only";
import { inArray } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import type { ApprovalItem, Ctx } from "@/lib/contracts";
import { NotFoundError, withBrand } from "@/lib/core";
import { roleCan } from "@/lib/identity";
import { getItem, listItems, searchItems, similarTitles, staleCount, titlesOf, type ItemVisibility } from "@/lib/knowledge";

/**
 * M7 web surface for M2: what the Knowledge pages and the approval cards read. Same rules as web.ts: every query
 * runs under the brand's RLS scope as the signed-in member, and only returns items they may see.
 */

const scope = (ctx: Ctx) => ({ brandId: ctx.brandId, userId: ctx.principalId });

export const VISIBILITY_LABELS: Record<ItemVisibility, string> = {
  restricted: "Owner and admins",
  brand: "Whole team",
  shareable: "Shareable with contributors",
};

async function names(tx: Tx, ids: (string | null)[]) {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  if (!unique.length) return new Map<string, string>();
  const rows = await tx.select({ id: schema.users.id, name: schema.users.name, email: schema.users.email }).from(schema.users).where(inArray(schema.users.id, unique));
  return new Map(rows.map((r) => [r.id, r.name || r.email || "Someone"]));
}

/** Up to this many items are offered as "this replaces…" choices (newest first). */
const REPLACE_CHOICES = 200;

/** Items a new or edited item could replace: current ones (not themselves replaced), newest first. */
async function replaceChoices(tx: Tx, ctx: Ctx, except?: string) {
  const { items } = await listItems(tx, ctx, { limit: REPLACE_CHOICES + 1 });
  return items.filter((i) => !i.replacedBy && i.id !== except).slice(0, REPLACE_CHOICES).map((i) => ({ id: i.id, title: i.title }));
}

/**
 * The Knowledge page: everything this person may see, newest first, or search results when there's a query.
 * `onlyStale` lists just the items that may be out of date.
 */
export async function knowledgeView(ctx: Ctx, query?: string, opts: { onlyStale?: boolean } = {}) {
  const q = query?.trim().slice(0, 300) ?? "";
  return withBrand(scope(ctx), async (tx) => {
    const { items, total } = await listItems(tx, ctx, { limit: 200, onlyStale: opts.onlyStale });
    const hits = q ? await searchItems(tx, ctx, q, { limit: 20, budgetTokens: 20_000 }) : null;
    return {
      query: q,
      total,
      onlyStale: !!opts.onlyStale,
      staleCount: await staleCount(tx, ctx),
      replaceChoices: await replaceChoices(tx, ctx),
      /** The owner adds and edits directly; everyone else's changes go to the owner. */
      appliesDirectly: roleCan(ctx.role, "approve_action"),
      canChooseRestricted: roleCan(ctx.role, "view_restricted"),
      items,
      hits: hits?.map((h) => ({
        itemId: h.citation.itemId,
        title: h.citation.title,
        version: h.citation.version,
        kind: h.citation.source,
        origin: h.origin,
        visibility: h.visibility as ItemVisibility,
        passage: h.text,
        staleWhy: h.staleWhy,
      })),
    };
  });
}

/** One item, with its history, for its page. Null when it doesn't exist or this person may not see it. */
export async function knowledgeItemView(ctx: Ctx, itemId: string, version?: number) {
  if (!/^[0-9a-f-]{36}$/i.test(itemId)) return null;
  return withBrand(scope(ctx), async (tx) => {
    try {
      const item = await getItem(tx, ctx, itemId, version);
      const people = await names(tx, item.versions.map((v) => v.authorId));
      return {
        item,
        versions: item.versions.map((v) => ({ ...v, authorName: v.authorId ? (people.get(v.authorId) ?? "Someone") : "Vybd" })),
        replaceChoices: await replaceChoices(tx, ctx, item.id),
        appliesDirectly: roleCan(ctx.role, "approve_action"),
        canChooseRestricted: roleCan(ctx.role, "view_restricted"),
      };
    } catch (err) {
      if (err instanceof NotFoundError) return null;
      throw err;
    }
  });
}

export type KnowledgeCard =
  | {
      kind: "add";
      items: {
        title: string;
        text: string;
        /** The whole text (up to FULL_TEXT_CHARS) when the excerpt cuts it short, for "Show all" on the card. */
        fullText: string | null;
        origin: string | null;
        visibility: string;
        uploaded: boolean;
        /** It cites web pages Vybd never loaded: only add_knowledge, where nothing is checked (unlike research and snapshots). */
        unchecked: boolean;
        chars: number;
        /** The title of the item it replaces ("an item that no longer exists" if gone). */
        replaces: string | null;
        checkBy: string | null;
        /** Items already in the brain with similar titles, when it doesn't say what it replaces. */
        similar: { id: string; title: string }[];
      }[];
    }
  | {
      kind: "update";
      title: string;
      baseVersion: number | null;
      changes: { label: string; from: string | null; to: string | null }[];
    }
  | { kind: "delete"; title: string; excerpt: string | null }
  | { kind: "missing" };

const WEB_LINK = /\bhttps?:\/\/|\bwww\.[a-z0-9-]+\.[a-z]/i;

/** How much of a long item an approval card can show in full; past this, the owner reads it after approving. */
export const FULL_TEXT_CHARS = 20_000;
const fullOf = (t: string) => (t.length > 600 || t.split("\n").length > 6 ? t.slice(0, FULL_TEXT_CHARS) : null);
const excerpt = (t: string, n = 600) => (t.length > n ? `${t.slice(0, n).trimEnd()}…` : t);
const vis = (v: unknown) => VISIBILITY_LABELS[(v as ItemVisibility) ?? "brand"] ?? String(v);

/** What a knowledge request would do, in words, for its approval card. Built from the structured input. */
export async function knowledgeCardOf(tx: Tx, ctx: Ctx, i: Pick<ApprovalItem, "tool" | "input">): Promise<KnowledgeCard | null> {
  const input = i.input as Record<string, unknown>;
  if (i.tool === "add_knowledge" || i.tool === "promote_memory" || i.tool === "save_snapshot" || i.tool === "save_positioning") {
    // Sharing a private note, a market snapshot or positioning options is adding one item, shown exactly as it will read in the knowledge.
    const items = (
      i.tool === "promote_memory"
        ? [{ title: input.title, text: input.text, visibility: input.visibility, origin: "a private note" }]
        : i.tool === "save_snapshot" || i.tool === "save_positioning"
          ? [{ ...(input.item as Record<string, unknown>), visibility: "brand" }]
          : Array.isArray(input.items)
          ? input.items
          : []
    ) as Record<string, unknown>[];
    const replaced = await titlesOf(tx, ctx, items.map((it) => it.replaces).filter((x): x is string => typeof x === "string"));
    return {
      kind: "add",
      items: await Promise.all(
        items.map(async (it) => ({
          title: String(it.title ?? ""),
          text: excerpt(String(it.text ?? "")),
          fullText: fullOf(String(it.text ?? "")),
          origin: typeof it.origin === "string" && it.origin.trim() ? it.origin : null,
          visibility: vis(it.visibility),
          uploaded: typeof it.fileId === "string",
          unchecked: i.tool === "add_knowledge" && WEB_LINK.test(`${it.origin ?? ""}\n${it.text ?? ""}`),
          chars: String(it.text ?? "").length,
          replaces: typeof it.replaces === "string" ? (replaced.get(it.replaces) ?? "an item that no longer exists") : null,
          checkBy: typeof it.checkBy === "string" ? it.checkBy : null,
          similar: typeof it.replaces === "string" ? [] : await similarTitles(tx, ctx, String(it.title ?? "")),
        })),
      ),
    };
  }
  if (i.tool !== "update_knowledge_item" && i.tool !== "delete_knowledge_item") return null;
  let current;
  try {
    current = await getItem(tx, ctx, String(input.itemId));
  } catch (err) {
    if (err instanceof NotFoundError) return { kind: "missing" };
    throw err;
  }
  if (i.tool === "delete_knowledge_item") return { kind: "delete", title: current.title, excerpt: excerpt(current.text, 300) };
  const changes: { label: string; from: string | null; to: string | null }[] = [];
  if (typeof input.title === "string" && input.title.trim() !== current.title) changes.push({ label: "Title", from: current.title, to: input.title });
  if (typeof input.text === "string" && input.text.trim() !== current.text) changes.push({ label: "Text", from: excerpt(current.text), to: excerpt(input.text) });
  if (input.origin !== undefined && (input.origin || null) !== current.origin) changes.push({ label: "Source", from: current.origin, to: (input.origin as string | null) || null });
  if (typeof input.visibility === "string" && input.visibility !== current.visibility) changes.push({ label: "Who can see it", from: vis(current.visibility), to: vis(input.visibility) });
  if (input.checkBy !== undefined && (input.checkBy ?? null) !== current.checkBy) {
    changes.push({ label: "Check again by", from: current.checkBy, to: (input.checkBy as string | null) ?? "No date" });
  }
  if (input.confirm === true) changes.push({ label: "Still correct", from: current.staleWhy, to: "Confirmed as still correct" });
  if (input.replacedBy !== undefined && (input.replacedBy ?? null) !== current.replacedBy) {
    const titles = await titlesOf(tx, ctx, [input.replacedBy, current.replacedBy].filter((x): x is string => typeof x === "string"));
    const name = (id: string | null) => (id ? `“${titles.get(id) ?? "an item that no longer exists"}”` : null);
    changes.push({
      label: "Replaced by",
      from: name(current.replacedBy),
      to: name((input.replacedBy as string | null) ?? null) ?? "Nothing: it comes back into search",
    });
  }
  return { kind: "update", title: current.title, baseVersion: typeof input.baseVersion === "number" ? input.baseVersion : null, changes };
}
