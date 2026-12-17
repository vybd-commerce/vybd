"use server";

import { createHash } from "node:crypto";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import type { ToolOutcome } from "@/lib/contracts";
import { NotFoundError, putFile, storageKey, withBrand } from "@/lib/core";
import { extractText, mimeOf, stageFile, UploadError } from "@/lib/knowledge";
import { requirePrincipal } from "@/lib/session";
import { memberCtx } from "@/lib/surfaces";
import { runner } from "@/lib/system";

/**
 * The Knowledge pages' writes. Like the brief, they go through the runner, so policy applies: the owner's own
 * changes save at once; everyone else's go to the owner as a request. Hard rules and Activity apply to all.
 */

export type KnowledgeFormState = { error: string | null; notice: string | null };

async function ctxFor(brandId: string) {
  const { userId } = await requirePrincipal(`/brands/${brandId}/knowledge`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) throw new NotFoundError("Brand not found");
  return ctx;
}

const str = (form: FormData, k: string) => String(form.get(k) ?? "").trim();
/** The same change, by the same person, is one action: a double submit can't save twice. */
const keyOf = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
const VIS = ["restricted", "brand", "shareable"] as const;
const visOf = (v: string) => (VIS as readonly string[]).includes(v) ? (v as (typeof VIS)[number]) : undefined;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idOf = (v: string) => (UUID.test(v) ? v : undefined);
const dateOf = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
/** "This replaces…" and "Check again by" on the add forms. */
const freshness = (form: FormData) => ({
  ...(idOf(str(form, "replaces")) && { replaces: idOf(str(form, "replaces")) }),
  ...(dateOf(str(form, "checkBy")) && { checkBy: dateOf(str(form, "checkBy")) }),
});

function outcome(out: ToolOutcome, saved: string): KnowledgeFormState {
  switch (out.status) {
    case "done":
      refresh();
      return { error: null, notice: saved };
    case "pending_approval":
      refresh();
      return { error: null, notice: "Sent to the owner for approval. Nothing has changed yet." };
    case "blocked":
      return { error: `Not saved. ${out.reasons.join(". ")}.`, notice: null };
    case "failed":
      return {
        error: /changed since version/.test(out.error)
          ? "Someone changed this item while you were editing. Copy your changes, reload the page, and apply them again."
          : `Not saved: ${out.error}`,
        notice: null,
      };
    case "denied":
      return { error: out.reason === "invalid_input" ? `Not saved: ${out.message}` : "You can't change this brand's knowledge.", notice: null };
  }
}

export async function addKnowledgeAction(_: KnowledgeFormState, form: FormData): Promise<KnowledgeFormState> {
  const brandId = str(form, "brandId");
  const ctx = await ctxFor(brandId);
  const item = {
    title: str(form, "title"),
    text: str(form, "text"),
    ...(str(form, "origin") && { origin: str(form, "origin") }),
    kind: str(form, "kind") === "note" ? ("note" as const) : ("document" as const),
    ...(visOf(str(form, "visibility")) && { visibility: visOf(str(form, "visibility")) }),
    ...freshness(form),
  };
  if (!item.title || !item.text) return { error: "Give it a title and some text.", notice: null };
  const note = str(form, "note").slice(0, 500);
  const out = await runner.run("add_knowledge", { items: [item], ...(note && { reason: note }) }, ctx, {
    idempotencyKey: `knowledge-add:${keyOf([ctx.principalId, item])}`,
  });
  return outcome(out, `Added "${item.title}".`);
}

export async function updateKnowledgeAction(_: KnowledgeFormState, form: FormData): Promise<KnowledgeFormState> {
  const brandId = str(form, "brandId");
  const ctx = await ctxFor(brandId);
  const itemId = str(form, "itemId");
  const baseVersion = Number(form.get("baseVersion"));
  const change = {
    itemId,
    ...(baseVersion > 0 && { baseVersion }),
    title: str(form, "title"),
    text: str(form, "text"),
    origin: str(form, "origin") || null,
    ...(visOf(str(form, "visibility")) && { visibility: visOf(str(form, "visibility")) }),
    // The editor always sends both: empty means none.
    checkBy: dateOf(str(form, "checkBy")) ?? null,
    replacedBy: idOf(str(form, "replacedBy")) ?? null,
  };
  if (!change.title || !change.text) return { error: "An item needs a title and some text. To remove it, delete it.", notice: null };
  const note = str(form, "note").slice(0, 500);
  const out = await runner.run("update_knowledge_item", { ...change, ...(note && { reason: note }) }, ctx, {
    idempotencyKey: `knowledge-edit:${keyOf([ctx.principalId, change])}`,
  });
  if (out.status === "done" && !(out.output as { changed: boolean }).changed) return { error: null, notice: "Nothing changed." };
  // Only the text, title or source make a new version; a date, a replacement or who can see it doesn't.
  const newVersion = out.status === "done" && (out.output as { version: number }).version !== baseVersion;
  return outcome(out, newVersion ? "Saved as a new version." : "Saved.");
}

/** "Still correct": someone checked the item and it holds. Resets its out-of-date flag. */
export async function confirmKnowledgeAction(_: KnowledgeFormState, form: FormData): Promise<KnowledgeFormState> {
  const brandId = str(form, "brandId");
  const ctx = await ctxFor(brandId);
  const itemId = str(form, "itemId");
  const baseVersion = Number(form.get("baseVersion"));
  const out = await runner.run("update_knowledge_item", { itemId, confirm: true, ...(baseVersion > 0 && { baseVersion }) }, ctx, {
    // One confirmation per person per version per day: a double click doesn't send two.
    idempotencyKey: `knowledge-confirm:${keyOf([ctx.principalId, itemId, baseVersion, new Date().toISOString().slice(0, 10)])}`,
  });
  return outcome(out, "Marked as still correct.");
}

export async function deleteKnowledgeAction(_: KnowledgeFormState, form: FormData): Promise<KnowledgeFormState> {
  const brandId = str(form, "brandId");
  const ctx = await ctxFor(brandId);
  const itemId = str(form, "itemId");
  const out = await runner.run("delete_knowledge_item", { itemId }, ctx, { idempotencyKey: `knowledge-delete:${keyOf([ctx.principalId, itemId, str(form, "baseVersion")])}` });
  if (out.status === "done") redirect(`/brands/${brandId}/knowledge?deleted=1`);
  return outcome(out, "Deleted.");
}

/** A uuid made from a hash, so the same upload by the same person is the same file (a double submit stores it once). */
const uuidOf = (hex: string) => `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;

/**
 * Upload a file: its text becomes a knowledge item; the file is kept for download. The text is pulled out here,
 * before anything is stored, so a file with no readable text is refused at once. The item itself goes through the
 * runner like any other add: the owner's saves at once, everyone else's waits for the owner.
 */
export async function uploadKnowledgeAction(_: KnowledgeFormState, form: FormData): Promise<KnowledgeFormState> {
  const brandId = str(form, "brandId");
  const ctx = await ctxFor(brandId);
  const file = form.get("file");
  if (!(file instanceof File) || !file.size) return { error: "Choose a file to upload.", notice: null };
  const name = file.name.replace(/[\r\n]/g, " ").slice(0, 200) || "Upload";
  const bytes = new Uint8Array(await file.arrayBuffer());

  let extracted;
  try {
    extracted = await extractText(name, bytes);
  } catch (err) {
    if (err instanceof UploadError) return { error: err.message, notice: null };
    console.error("[knowledge] text extraction failed", err);
    return { error: "That file couldn't be read.", notice: null };
  }

  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const title = str(form, "title") || name.replace(/\.[a-z0-9]+$/i, "");
  const visibility = visOf(str(form, "visibility"));
  const fresh = freshness(form);
  const fileKey = keyOf([ctx.principalId, sha256, title, visibility, fresh]);
  const fileId = uuidOf(fileKey);
  const key = storageKey(ctx.brandId, fileId);

  try {
    await putFile(key, bytes);
  } catch (err) {
    // Already stored by an earlier submit of the same upload.
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }
  await withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, (tx) =>
    stageFile(tx, ctx, { id: fileId, name, mime: mimeOf(extracted.kind), size: bytes.byteLength, sha256, storageKey: key, textChars: extracted.text.length }),
  ).catch((err) => {
    // The same upload again: its record is already there.
    if (!/duplicate key/.test(String(err?.cause ?? err))) throw err;
  });

  const item = { title, text: extracted.text, origin: name, kind: "document" as const, ...(visibility && { visibility }), ...fresh, fileId };
  const note = str(form, "note").slice(0, 500);
  const out = await runner.run("add_knowledge", { items: [item], ...(note && { reason: note }) }, ctx, {
    idempotencyKey: `knowledge-upload:${fileKey}`,
  });
  const cut = extracted.truncated ? " Only the first 200,000 characters were kept." : "";
  const result = outcome(out, `Added "${title}" from ${name}.${cut}`);
  return result.notice && out.status === "pending_approval" ? { ...result, notice: result.notice + cut } : result;
}
