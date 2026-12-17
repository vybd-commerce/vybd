"use client";

import { useActionState, useState } from "react";
import { deleteProductAction, saveProductAction, type ProductFormState } from "@/app/brands/products-actions";

const input = "mt-1.5 h-10 w-full rounded-lg border border-line bg-bg px-3 text-[15px] text-body outline-none focus:border-ink-3";
const label = "text-[14px] font-medium text-ink";
const small = "text-[12px] font-medium text-ink-2";
const submit = "press h-10 shrink-0 rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60";
const ghost = "press h-9 rounded-full border border-line px-4 text-[14px] font-medium text-ink hover:border-ink-3 disabled:opacity-50";
const initial: ProductFormState = { error: null, notice: null };

export interface VariantDraft {
  options: string[];
  sku: string;
  price: string;
  compareAtPrice: string;
  cost: string;
  inventoryQuantity: string;
  /** Who supplies it, main first. Only shown to (and sent by) the owner and admins. */
  suppliers: SupplierLinkDraft[];
  // Not edited here yet; carried through so saving never wipes them.
  barcode: string | null;
  weight: string | null;
  weightUnit: string | null;
}

export interface SupplierLinkDraft {
  supplierId: string;
  supplierSku: string;
  unitCost: string;
}

export interface ProductDraft {
  title: string;
  description: string;
  productType: string;
  vendor: string;
  tags: string;
  status: "active" | "draft" | "archived";
  currency: string;
  options: string[];
  variants: VariantDraft[];
}

export const emptyVariant = (n: number): VariantDraft => ({
  options: Array(n).fill(""),
  sku: "",
  price: "",
  compareAtPrice: "",
  cost: "",
  inventoryQuantity: "",
  suppliers: [],
  barcode: null,
  weight: null,
  weightUnit: null,
});

/** The draft as the product tools take it. Empty optional fields are left out (or null), never sent as "". */
function toPayload(d: ProductDraft, seesCost: boolean) {
  const opt = (s: string) => s.trim() || null;
  return {
    title: d.title,
    description: d.description,
    productType: opt(d.productType),
    vendor: opt(d.vendor),
    tags: d.tags.split(",").map((t) => t.trim()).filter(Boolean),
    status: d.status,
    currency: d.currency.trim().toUpperCase() || "USD",
    options: d.options.map((o) => o.trim()),
    variants: d.variants.map((v) => ({
      options: v.options.map((o) => o.trim()),
      sku: opt(v.sku),
      price: v.price.trim(),
      compareAtPrice: opt(v.compareAtPrice),
      // Someone who can't see costs sends none; the server keeps the existing ones.
      cost: seesCost ? opt(v.cost) : null,
      // Left out for someone who can't see suppliers: the server keeps the ones it has.
      ...(seesCost && {
        suppliers: v.suppliers.filter((x) => x.supplierId).map((x) => ({ supplierId: x.supplierId, supplierSku: opt(x.supplierSku), unitCost: opt(x.unitCost) })),
      }),
      inventoryQuantity: v.inventoryQuantity.trim() === "" ? null : Number(v.inventoryQuantity),
      barcode: v.barcode,
      weight: v.weight,
      weightUnit: v.weightUnit,
    })),
  };
}

function Status({ state, idle }: { state: ProductFormState; idle: string }) {
  return (
    <div aria-live="polite" className="text-[14px]">
      {state.error ? (
        <p role="alert" className="text-danger">
          {state.error}
        </p>
      ) : (
        <p className={state.notice ? "text-ink" : "text-ink-3"}>{state.notice ?? idle}</p>
      )}
    </div>
  );
}

interface EditorProps {
  brandId: string;
  productId?: string;
  version?: number;
  draft: ProductDraft;
  appliesDirectly: boolean;
  seesCost: boolean;
  /** The brand's suppliers, to pick from (owner and admins only). */
  supplierChoices: { id: string; name: string }[];
  brandSuppliersHref: string;
}

/** Add or edit a product. A save replaces the product with what's on screen, as a new version. */
export function ProductEditor(p: EditorProps) {
  const [d, setD] = useState<ProductDraft>(p.draft);
  const [state, action, pending] = useActionState(saveProductAction, initial);
  const set = <K extends keyof ProductDraft>(k: K, v: ProductDraft[K]) => setD((x) => ({ ...x, [k]: v }));
  const setVariant = (n: number, patch: Partial<VariantDraft>) => setD((x) => ({ ...x, variants: x.variants.map((v, i) => (i === n ? { ...v, ...patch } : v)) }));
  const setOptions = (options: string[]) =>
    setD((x) => ({
      ...x,
      options,
      variants: x.variants.map((v) => ({ ...v, options: options.map((_, i) => v.options[i] ?? "") })),
    }));
  const id = (s: string) => `p-${s}`;

  return (
    <form action={action} className="mt-8 space-y-8">
      <input type="hidden" name="brandId" value={p.brandId} />
      {p.productId && <input type="hidden" name="productId" value={p.productId} />}
      {p.version && <input type="hidden" name="baseVersion" value={p.version} />}
      <input type="hidden" name="product" value={JSON.stringify(toPayload(d, p.seesCost))} />

      <section className="space-y-5" aria-label="Product">
        <div>
          <label htmlFor={id("title")} className={label}>
            Title
          </label>
          <input id={id("title")} required maxLength={255} value={d.title} onChange={(e) => set("title", e.target.value)} placeholder="e.g. Oak & Ember Candle" className={input} />
        </div>
        <div>
          <label htmlFor={id("desc")} className={label}>
            Description
          </label>
          <textarea
            id={id("desc")}
            rows={4}
            maxLength={20000}
            value={d.description}
            onChange={(e) => set("description", e.target.value)}
            className="mt-1.5 w-full resize-y rounded-lg border border-line bg-bg px-3 py-2 text-[15px] leading-6 text-body outline-none focus:border-ink-3"
          />
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <div>
            <label htmlFor={id("type")} className={label}>
              Type
            </label>
            <input id={id("type")} maxLength={255} value={d.productType} onChange={(e) => set("productType", e.target.value)} placeholder="e.g. Candle" className={input} />
          </div>
          <div>
            <label htmlFor={id("vendor")} className={label}>
              Vendor
            </label>
            <input id={id("vendor")} maxLength={255} value={d.vendor} onChange={(e) => set("vendor", e.target.value)} className={input} />
          </div>
          <div>
            <label htmlFor={id("tags")} className={label}>
              Tags <span className="font-normal text-ink-3">(comma-separated)</span>
            </label>
            <input id={id("tags")} value={d.tags} onChange={(e) => set("tags", e.target.value)} placeholder="winter, bestseller" className={input} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor={id("status")} className={label}>
                Status
              </label>
              <select id={id("status")} value={d.status} onChange={(e) => set("status", e.target.value as ProductDraft["status"])} className={`${input} pr-8`}>
                <option value="active">Active</option>
                <option value="draft">Draft</option>
                <option value="archived">Archived</option>
              </select>
            </div>
            <div>
              <label htmlFor={id("cur")} className={label}>
                Currency
              </label>
              <input id={id("cur")} maxLength={3} value={d.currency} onChange={(e) => set("currency", e.target.value.toUpperCase())} className={`${input} uppercase`} />
            </div>
          </div>
        </div>
      </section>

      <section aria-labelledby={id("opts-h")}>
        <h2 id={id("opts-h")} className="text-[16px] font-semibold text-ink">
          Options
        </h2>
        <p className="mt-0.5 text-[13px] text-ink-3">Like Size or Scent, up to three. Each variant below has a value for each. Leave none for a product that comes one way.</p>
        <div className="mt-3 space-y-2">
          {d.options.map((o, n) => (
            <div key={n} className="flex gap-2">
              <label htmlFor={id(`opt-${n}`)} className="sr-only">
                Option {n + 1} name
              </label>
              <input
                id={id(`opt-${n}`)}
                required
                maxLength={100}
                value={o}
                onChange={(e) => setOptions(d.options.map((x, i) => (i === n ? e.target.value : x)))}
                placeholder={["Size", "Scent", "Color"][n]}
                className={`${input} mt-0`}
              />
              <button type="button" onClick={() => setOptions(d.options.filter((_, i) => i !== n))} className={ghost} aria-label={`Remove option ${o || n + 1}`}>
                Remove
              </button>
            </div>
          ))}
          {d.options.length < 3 && (
            <button type="button" onClick={() => setOptions([...d.options, ""])} className={ghost}>
              Add option
            </button>
          )}
        </div>
      </section>

      <section aria-labelledby={id("vars-h")}>
        <div className="flex items-baseline justify-between gap-3">
          <h2 id={id("vars-h")} className="text-[16px] font-semibold text-ink">
            Variants
          </h2>
          <span className="font-mono text-[12px] text-ink-3">{d.variants.length}</span>
        </div>
        <p className="mt-0.5 text-[13px] text-ink-3">
          One per combination{d.options.length ? ` of ${d.options.filter(Boolean).join(" and ") || "options"}` : ""}. Prices in {d.currency || "USD"}.
          {!p.seesCost && " Costs are only shown to the owner and admins."}
        </p>
        <ol className="mt-3 space-y-3">
          {d.variants.map((v, n) => (
            <li key={n} className="rounded-xl border border-line p-4">
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="text-[14px] font-medium text-ink">{v.options.filter(Boolean).join(" / ") || (d.options.length ? `Variant ${n + 1}` : "Default")}</h3>
                {d.variants.length > 1 && (
                  <button type="button" onClick={() => set("variants", d.variants.filter((_, i) => i !== n))} className="press rounded-md px-2 py-1 text-[13px] text-ink-2 hover:bg-subtle">
                    Remove
                  </button>
                )}
              </div>
              <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3">
                {d.options.map((o, i) => (
                  <div key={i}>
                    <label htmlFor={id(`v${n}-o${i}`)} className={small}>
                      {o || `Option ${i + 1}`}
                    </label>
                    <input
                      id={id(`v${n}-o${i}`)}
                      required
                      maxLength={100}
                      value={v.options[i] ?? ""}
                      onChange={(e) => setVariant(n, { options: v.options.map((x, j) => (j === i ? e.target.value : x)) })}
                      className={input}
                    />
                  </div>
                ))}
                <div>
                  <label htmlFor={id(`v${n}-price`)} className={small}>
                    Price
                  </label>
                  <input id={id(`v${n}-price`)} required inputMode="decimal" pattern="\d{1,10}(\.\d{1,2})?" title="An amount like 34 or 34.00" value={v.price} onChange={(e) => setVariant(n, { price: e.target.value })} placeholder="34.00" className={input} />
                </div>
                <div>
                  <label htmlFor={id(`v${n}-cmp`)} className={small}>
                    Compare-at
                  </label>
                  <input id={id(`v${n}-cmp`)} inputMode="decimal" pattern="\d{1,10}(\.\d{1,2})?" title="An amount like 40 or 40.00" value={v.compareAtPrice} onChange={(e) => setVariant(n, { compareAtPrice: e.target.value })} className={input} />
                </div>
                {p.seesCost && (
                  <div>
                    <label htmlFor={id(`v${n}-cost`)} className={small}>
                      Cost
                    </label>
                    <input id={id(`v${n}-cost`)} inputMode="decimal" pattern="\d{1,10}(\.\d{1,2})?" title="An amount like 9.80" value={v.cost} onChange={(e) => setVariant(n, { cost: e.target.value })} className={input} />
                  </div>
                )}
                <div>
                  <label htmlFor={id(`v${n}-sku`)} className={small}>
                    SKU
                  </label>
                  <input id={id(`v${n}-sku`)} maxLength={100} value={v.sku} onChange={(e) => setVariant(n, { sku: e.target.value })} className={input} />
                </div>
                <div>
                  <label htmlFor={id(`v${n}-qty`)} className={small}>
                    Stock
                  </label>
                  <input id={id(`v${n}-qty`)} inputMode="numeric" pattern="-?\d{1,9}" title="A whole number" value={v.inventoryQuantity} onChange={(e) => setVariant(n, { inventoryQuantity: e.target.value })} placeholder="not tracked" className={input} />
                </div>
              </div>
              {p.seesCost && <VariantSuppliers n={n} v={v} choices={p.supplierChoices} href={p.brandSuppliersHref} onChange={(suppliers) => setVariant(n, { suppliers })} />}
            </li>
          ))}
        </ol>
        <button type="button" onClick={() => set("variants", [...d.variants, emptyVariant(d.options.length)])} className={`${ghost} mt-3`} disabled={d.variants.length >= 100}>
          Add variant
        </button>
      </section>

      {!p.appliesDirectly && (
        <div>
          <label htmlFor={id("note")} className={label}>
            Note for the owner <span className="font-normal text-ink-3">(optional)</span>
          </label>
          <input id={id("note")} name="note" maxLength={500} placeholder="Why this change?" className={input} />
        </div>
      )}

      <div className="sticky bottom-0 -mx-4 flex flex-col gap-2 border-t border-line bg-bg px-4 py-4 sm:flex-row sm:items-center sm:justify-between md:-mx-6 md:px-6">
        <Status
          state={state}
          idle={p.appliesDirectly ? (p.productId ? "Changes save as a new version straight away." : "It's added straight away.") : "The owner approves it before it counts."}
        />
        <button type="submit" disabled={pending} className={submit}>
          {pending ? "Saving…" : !p.appliesDirectly ? "Send for approval" : p.productId ? "Save changes" : "Add product"}
        </button>
      </div>
    </form>
  );
}

/** A variant's suppliers: pick from the brand's list, with the supplier's code and unit cost. Main supplier first. */
function VariantSuppliers({ n, v, choices, href, onChange }: { n: number; v: VariantDraft; choices: { id: string; name: string }[]; href: string; onChange: (s: SupplierLinkDraft[]) => void }) {
  const id = (s: string) => `p-v${n}-sup-${s}`;
  const set = (i: number, patch: Partial<SupplierLinkDraft>) => onChange(v.suppliers.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const free = choices.filter((c) => !v.suppliers.some((x) => x.supplierId === c.id));
  return (
    <div className="mt-3 border-t border-line pt-3">
      <p className="text-[12px] font-medium text-ink-2">Suppliers</p>
      {v.suppliers.length === 0 && (
        <p className="mt-1 text-[13px] text-ink-3">
          {choices.length ? "None yet." : (
            <>
              The brand has no suppliers yet. <a href={href} className="underline underline-offset-2">Add one</a> first.
            </>
          )}
        </p>
      )}
      <ul className="mt-1 space-y-2">
        {v.suppliers.map((x, i) => (
          <li key={i} className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_120px_110px_auto] sm:items-end">
            <div className="col-span-2 sm:col-span-1">
              <label htmlFor={id(`${i}`)} className={small}>
                {i === 0 ? "Main supplier" : `Supplier ${i + 1}`}
              </label>
              <select id={id(`${i}`)} required value={x.supplierId} onChange={(e) => set(i, { supplierId: e.target.value })} className={`${input} pr-8`}>
                <option value="">Choose…</option>
                {choices
                  .filter((c) => c.id === x.supplierId || !v.suppliers.some((o) => o.supplierId === c.id))
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label htmlFor={id(`${i}-sku`)} className={small}>
                Their code
              </label>
              <input id={id(`${i}-sku`)} maxLength={100} value={x.supplierSku} onChange={(e) => set(i, { supplierSku: e.target.value })} className={input} />
            </div>
            <div>
              <label htmlFor={id(`${i}-cost`)} className={small}>
                Unit cost
              </label>
              <input id={id(`${i}-cost`)} inputMode="decimal" pattern="\d{1,10}(\.\d{1,2})?" title="An amount like 2.10" value={x.unitCost} onChange={(e) => set(i, { unitCost: e.target.value })} className={input} />
            </div>
            <button type="button" onClick={() => onChange(v.suppliers.filter((_, j) => j !== i))} className="press col-span-2 h-10 justify-self-start rounded-md px-2 text-[13px] text-ink-2 hover:bg-subtle sm:col-span-1" aria-label={`Remove supplier ${i + 1}`}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      {free.length > 0 && v.suppliers.length < 5 && (
        <button type="button" onClick={() => onChange([...v.suppliers, { supplierId: "", supplierSku: "", unitCost: "" }])} className={`${ghost} mt-2`}>
          Add supplier
        </button>
      )}
    </div>
  );
}

/** Delete, after a confirm step on the page itself (no browser dialog). */
export function DeleteProduct({ brandId, productId, version, appliesDirectly }: { brandId: string; productId: string; version: number; appliesDirectly: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const [state, action, pending] = useActionState(deleteProductAction, initial);
  if (state.notice) return <p className="text-[14px] text-ink">{state.notice}</p>;
  if (!confirming) {
    return (
      <button type="button" onClick={() => setConfirming(true)} className="press h-9 rounded-full border border-line px-4 text-[14px] font-medium text-danger hover:border-danger">
        {appliesDirectly ? "Delete product" : "Ask to delete"}
      </button>
    );
  }
  return (
    <form action={action} className="flex flex-col gap-2 sm:flex-row sm:items-center">
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="productId" value={productId} />
      <input type="hidden" name="baseVersion" value={version} />
      <p className="text-[14px] text-ink-2">{appliesDirectly ? "Delete it, its variants and its history for good? To hide it, set it to Archived instead." : "Ask the owner to delete it?"}</p>
      <div className="flex gap-2">
        <button type="button" onClick={() => setConfirming(false)} className={ghost}>
          Cancel
        </button>
        <button type="submit" disabled={pending} className="press h-9 rounded-full bg-danger px-4 text-[14px] font-medium text-white disabled:opacity-60">
          {pending ? "Deleting…" : appliesDirectly ? "Delete for good" : "Send request"}
        </button>
      </div>
      {state.error && (
        <p role="alert" className="text-[13px] text-danger">
          {state.error}
        </p>
      )}
    </form>
  );
}
