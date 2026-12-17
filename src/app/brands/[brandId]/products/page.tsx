import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePrincipal } from "@/lib/session";
import { memberCtx, productsView } from "@/lib/surfaces";

const STATUSES = [
  { key: "active", label: "Active" },
  { key: "draft", label: "Draft" },
  { key: "archived", label: "Archived" },
  { key: "any", label: "All" },
] as const;

export default async function ProductsPage({ params, searchParams }: PageProps<"/brands/[brandId]/products">) {
  const { brandId } = await params;
  const sp = await searchParams;
  const { userId } = await requirePrincipal(`/brands/${brandId}/products`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await productsView(ctx, { query: typeof sp.q === "string" ? sp.q : undefined, status: typeof sp.status === "string" ? sp.status : undefined });
  const base = `/brands/${brandId}/products`;
  const href = (status: string) => `${base}?${new URLSearchParams({ ...(view.query && { q: view.query }), ...(status !== "active" && { status }) })}`;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[860px] px-4 py-8 md:px-8 md:py-12">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">Products</h1>
          <span className="font-mono text-[12px] text-ink-3">
            {view.total} product{view.total === 1 ? "" : "s"}
          </span>
        </div>
        <p className="mt-2 max-w-[600px] text-ink-2">
          The exact record of what the brand sells: every variant&rsquo;s price, SKU and stock. Agents and connected AI apps quote these values instead of guessing.
          {!view.appliesDirectly && " Only the owner changes them directly, so your changes go to them for approval."}
        </p>

        {sp.deleted === "1" && <p className="mt-4 rounded-lg bg-subtle px-3 py-2 text-[14px] text-ink">Deleted.</p>}

        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <nav aria-label="Status" className="flex gap-1 rounded-full border border-line p-0.5 self-start">
            {STATUSES.map((s) => (
              <Link
                key={s.key}
                href={href(s.key)}
                aria-current={view.status === s.key ? "page" : undefined}
                className="press rounded-full px-3 py-1 text-[13px] font-medium text-ink-2 hover:text-ink aria-[current]:bg-ink aria-[current]:text-bg"
              >
                {s.label}
              </Link>
            ))}
          </nav>
          <Link href={`${base}/new`} className="press inline-flex h-10 items-center justify-center rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover">
            Add product
          </Link>
        </div>

        <form action={base} role="search" className="mt-5 flex gap-2">
          {view.status !== "active" && <input type="hidden" name="status" value={view.status} />}
          <label htmlFor="pq" className="sr-only">
            Find products
          </label>
          <input
            id="pq"
            name="q"
            type="search"
            defaultValue={view.query}
            placeholder="Find by name, type, tag or SKU"
            className="h-10 min-w-0 flex-1 rounded-full border border-line bg-bg px-4 text-[15px] text-body outline-none focus:border-ink-3"
          />
          <button className="press h-10 shrink-0 rounded-full border border-line px-4 font-medium text-ink hover:border-ink-3">Find</button>
        </form>

        {view.rows.length === 0 ? (
          <div className="arrive mt-8 rounded-2xl border border-dashed border-line px-6 py-12 text-center">
            <p className="font-display text-[24px] text-ink">{view.query ? `No product matches “${view.query}”` : "No products yet"}</p>
            <p className="mt-1 text-ink-2">
              {view.query ? "Every word has to match. Try fewer words, or a SKU." : "Add the first one, with its sizes, prices and SKUs. A Shopify import comes later."}
            </p>
          </div>
        ) : (
          <ul className="mt-6 divide-y divide-line rounded-2xl border border-line" aria-label="Products">
            {view.rows.map((r) => (
              <li key={r.id}>
                <Link href={`${base}/${r.id}`} className="press grid gap-1 px-4 py-3 hover:bg-subtle sm:grid-cols-[1fr_auto] sm:items-center sm:gap-6">
                  <span className="min-w-0">
                    <span className="flex items-center gap-2">
                      <span className="truncate font-medium text-ink">{r.title}</span>
                      {r.status !== "active" && <span className="shrink-0 rounded-full bg-subtle px-2 py-0.5 text-[11px] font-medium text-ink-2">{r.status}</span>}
                    </span>
                    <span className="block truncate text-[12px] text-ink-3">
                      {[r.productType, `${r.variants} variant${r.variants === 1 ? "" : "s"}`, r.skus.length ? r.skus.slice(0, 3).join(", ") + (r.skus.length > 3 ? "…" : "") : null].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <span className="flex gap-4 text-[14px] sm:justify-end">
                    <span className="font-medium text-ink tabular-nums">{r.price}</span>
                    <span className="text-ink-3 tabular-nums">{r.stock === null ? "stock not tracked" : `${r.stock} in stock`}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
