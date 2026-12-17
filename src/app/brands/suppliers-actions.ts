"use server";

import { createHash } from "node:crypto";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import type { ToolOutcome } from "@/lib/contracts";
import { NotFoundError } from "@/lib/core";
import { requirePrincipal } from "@/lib/session";
import { memberCtx } from "@/lib/surfaces";
import { runner } from "@/lib/system";

/** The Suppliers pages' writes, through the runner like every change: the owner's save at once, others' wait. */

export type SupplierFormState = { error: string | null; notice: string | null };

async function ctxFor(brandId: string) {
  const { userId } = await requirePrincipal(`/brands/${brandId}/suppliers`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) throw new NotFoundError("Brand not found");
  return ctx;
}

const str = (form: FormData, k: string) => String(form.get(k) ?? "").trim();
const keyOf = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
const whole = (v: string) => (v === "" ? null : Number(v));

function outcome(out: ToolOutcome, saved: string): SupplierFormState {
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
          ? "Someone changed this supplier while you were editing. Copy your changes, reload the page, and apply them again."
          : `Not saved: ${out.error}`,
        notice: null,
      };
    case "denied":
      return { error: out.reason === "invalid_input" ? `Not saved: ${out.message}` : "You can't change this brand's suppliers.", notice: null };
  }
}

function fieldsOf(form: FormData) {
  return {
    name: str(form, "name"),
    contact: str(form, "contact") || null,
    website: str(form, "website") || null,
    location: str(form, "location") || null,
    leadTimeDays: whole(str(form, "leadTimeDays")),
    minOrderQuantity: whole(str(form, "minOrderQuantity")),
    currency: str(form, "currency").toUpperCase() || "USD",
    notes: str(form, "notes"),
  };
}

export async function saveSupplierAction(_: SupplierFormState, form: FormData): Promise<SupplierFormState> {
  const brandId = str(form, "brandId");
  const ctx = await ctxFor(brandId);
  const fields = fieldsOf(form);
  if (!fields.name) return { error: "Give the supplier a name.", notice: null };
  const note = str(form, "note").slice(0, 500);
  const supplierId = str(form, "supplierId");
  if (supplierId) {
    const input = { ...fields, supplierId, baseVersion: Number(form.get("baseVersion")), ...(note && { reason: note }) };
    const out = await runner.run("update_supplier", input, ctx, { idempotencyKey: `supplier-edit:${keyOf([ctx.principalId, input])}` });
    if (out.status === "done" && !(out.output as { changed: boolean }).changed) return { error: null, notice: "Nothing changed." };
    return outcome(out, "Saved.");
  }
  const input = { ...fields, ...(note && { reason: note }) };
  const out = await runner.run("create_supplier", input, ctx, { idempotencyKey: `supplier-add:${keyOf([ctx.principalId, input])}` });
  if (out.status === "done") redirect(`/brands/${brandId}/suppliers/${(out.output as { supplierId: string }).supplierId}?added=1`);
  return outcome(out, "Added.");
}

export async function deleteSupplierAction(_: SupplierFormState, form: FormData): Promise<SupplierFormState> {
  const brandId = str(form, "brandId");
  const ctx = await ctxFor(brandId);
  const supplierId = str(form, "supplierId");
  const out = await runner.run("delete_supplier", { supplierId }, ctx, {
    idempotencyKey: `supplier-delete:${keyOf([ctx.principalId, supplierId, str(form, "baseVersion")])}`,
  });
  if (out.status === "done") redirect(`/brands/${brandId}/suppliers?deleted=1`);
  return outcome(out, "Deleted.");
}
