import type { Product } from "@/lib/products";
import type { ProductDraft } from "./products";

/** A stored product as the editor's starting point. */
export function draftOf(p: Product): ProductDraft {
  return {
    title: p.title,
    description: p.description,
    productType: p.productType ?? "",
    vendor: p.vendor ?? "",
    tags: p.tags.join(", "),
    status: p.status,
    currency: p.currency,
    options: p.options,
    variants: p.variants.map((v) => ({
      options: v.options,
      sku: v.sku ?? "",
      price: v.price,
      compareAtPrice: v.compareAtPrice ?? "",
      cost: v.cost ?? "",
      inventoryQuantity: v.inventoryQuantity === null ? "" : String(v.inventoryQuantity),
      suppliers: v.suppliers.map((x) => ({ supplierId: x.supplierId, supplierSku: x.supplierSku ?? "", unitCost: x.unitCost ?? "" })),
      barcode: v.barcode,
      weight: v.weight,
      weightUnit: v.weightUnit,
    })),
  };
}

export const NEW_PRODUCT: ProductDraft = {
  title: "",
  description: "",
  productType: "",
  vendor: "",
  tags: "",
  status: "active",
  currency: "USD",
  options: [],
  variants: [{ options: [], sku: "", price: "", compareAtPrice: "", cost: "", inventoryQuantity: "", suppliers: [], barcode: null, weight: null, weightUnit: null }],
};
