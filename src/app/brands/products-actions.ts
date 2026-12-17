"use server";

import { createHash } from "node:crypto";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import type { ToolOutcome } from "@/lib/contracts";
import { NotFoundError } from "@/lib/core";
import { requirePrincipal } from "@/lib/session";
import { memberCtx } from "@/lib/surfaces";
import { runner } from "@/lib/system";

/**
 * The Products pages' writes. Like knowledge, they go through the runner: the owner's own changes save at once,
 * everyone else's go to the owner as a request. The editor sends the whole product as JSON, Shopify-style; the
 * product tools check it (same rules as for an agent).
 */

export type ProductFormState = { error: string | null; notice: string | null };

async function ctxFor(brandId: string) {
  const { userId } = await requirePrincipal(`/brands/${brandId}/products`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) throw new NotFoundError("Brand not found");
  return ctx;
}

const str = (form: FormData, k: string) => String(form.get(k) ?? "").trim();
/** The same change, by the same person, is one action: a double submit can't save twice. */
const keyOf = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

function outcome(out: ToolOutcome, saved: string): ProductFormState {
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
          ? "Someone changed this product while you were editing. Copy your changes, reload the page, and apply them again."
          : `Not saved: ${out.error}`,
        notice: null,
      };
    case "denied":
      return { error: out.reason === "invalid_input" ? `Not saved: ${out.message}` : "You can't change this brand's products.", notice: null };
  }
}

export async function saveProductAction(_: ProductFormState, form: FormData): Promise<ProductFormState> {
  const brandId = str(form, "brandId");
  const ctx = await ctxFor(brandId);
  let product: Record<string, unknown>;
  try {
    product = JSON.parse(str(form, "product"));
  } catch {
    return { error: "Not saved: the form didn't send a product. Reload and try again.", notice: null };
  }
  const note = str(form, "note").slice(0, 500);
  const productId = str(form, "productId");
  if (productId) {
    const input = { ...product, productId, baseVersion: Number(form.get("baseVersion")), ...(note && { reason: note }) };
    const out = await runner.run("update_product", input, ctx, { idempotencyKey: `product-edit:${keyOf([ctx.principalId, input])}` });
    if (out.status === "done" && !(out.output as { changed: boolean }).changed) return { error: null, notice: "Nothing changed." };
    return outcome(out, "Saved as a new version.");
  }
  const input = { ...product, ...(note && { reason: note }) };
  const out = await runner.run("create_product", input, ctx, { idempotencyKey: `product-add:${keyOf([ctx.principalId, input])}` });
  if (out.status === "done") redirect(`/brands/${brandId}/products/${(out.output as { productId: string }).productId}?added=1`);
  return outcome(out, "Added.");
}

export async function deleteProductAction(_: ProductFormState, form: FormData): Promise<ProductFormState> {
  const brandId = str(form, "brandId");
  const ctx = await ctxFor(brandId);
  const productId = str(form, "productId");
  const out = await runner.run("delete_product", { productId }, ctx, {
    idempotencyKey: `product-delete:${keyOf([ctx.principalId, productId, str(form, "baseVersion")])}`,
  });
  if (out.status === "done") redirect(`/brands/${brandId}/products?deleted=1`);
  return outcome(out, "Deleted.");
}
