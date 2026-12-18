import { notFound } from "next/navigation";
import { timeAgo } from "@/components/workspace/format";
import { PlanActions } from "@/components/workspace/own-work";
import { requirePrincipal } from "@/lib/session";
import { memberCtx, pricesView, type PricesView } from "@/lib/surfaces";

type Plan = PricesView["mine"][number];

const COST_NAMES: [string, string, "money" | "pct" | "units"][] = [
  ["unitCost", "Unit cost", "money"],
  ["orderUnits", "Order size", "units"],
  ["freightPerOrder", "Freight per order", "money"],
  ["dutyPct", "Duty", "pct"],
  ["perSaleCost", "Packing and shipping per sale", "money"],
  ["feePct", "Fees", "pct"],
  ["feeFixed", "Fixed fee per sale", "money"],
  ["adCostPerSale", "Ads per sale", "money"],
];

/** Two decimals, for columns that line up. */
const cents = (n: number) => `${n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

export default async function PricesPage({ params }: PageProps<"/brands/[brandId]/prices">) {
  const { brandId } = await params;
  const { userId } = await requirePrincipal(`/brands/${brandId}/prices`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await pricesView(ctx);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">Prices</h1>
        <p className="mt-2 max-w-[560px] text-ink-2">
          Price plans your Claude worked out with you: what a unit really costs, the margin at each price, and the cash an order ties up. Our server does the arithmetic.
          {view.floor != null && ` The brand's price floor is ${money(view.floor)}.`} Yours are private, the owner included, until you share one with the team.
        </p>

        <section className="mt-8" aria-labelledby="mine-h">
          <h2 id="mine-h" className="text-[18px] font-semibold text-ink">
            Your price plans
          </h2>
          {view.mine.length === 0 ? (
            <p className="mt-3 rounded-2xl border border-dashed border-line px-4 py-6 text-center text-[14px] text-ink-3">
              None yet. Ask your Claude to work out the price and margin for a product.
            </p>
          ) : (
            <>
              <p className="mt-1 text-[13px] text-ink-3">Unshared plans left untouched for {view.keepDays} days are deleted.</p>
              <ul className="mt-3 space-y-4">
                {view.mine.map((p) => (
                  <PlanCard key={p.id} brandId={brandId} p={p} />
                ))}
              </ul>
            </>
          )}
        </section>

        <section className="mt-10" aria-labelledby="shared-h">
          <h2 id="shared-h" className="text-[18px] font-semibold text-ink">
            Shared by the team
          </h2>
          {view.shared.length === 0 ? (
            <p className="mt-3 text-[14px] text-ink-3">Nothing shared by teammates yet.</p>
          ) : (
            <ul className="mt-3 space-y-4">
              {view.shared.map((p) => (
                <PlanCard key={p.id} brandId={brandId} p={p} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function PlanCard({ brandId, p }: { brandId: string; p: Plan }) {
  const c = p.costs as Record<string, number | null>;
  const hasAds = p.check.results.some((r) => r.afterAds != null);
  const hasPayback = p.check.results.some((r) => r.paybackUnits != null);
  const notes = p.check.results.flatMap((r) => [
    ...r.problems.map((x) => ({ key: `p-${r.price}-${x}`, text: `${money(r.price)}: ${x}`, bad: true })),
    ...r.flags.map((x) => ({ key: `f-${r.price}-${x}`, text: `${money(r.price)}: ${x}`, bad: false })),
  ]);
  return (
    <li className="rounded-2xl border border-line bg-bg p-4 md:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-[13px] font-medium text-ink-3">{p.by ? `${p.by}, shared ${timeAgo(p.sharedAt!)}` : timeAgo(p.updatedAt)}</p>
        {p.mine && <span className={`rounded-full px-2 py-0.5 text-[12px] font-medium ${p.sharedAt ? "bg-accent-soft text-ink" : "bg-subtle text-ink-2"}`}>{p.sharedAt ? "Shared with the team" : "Private"}</span>}
      </div>
      <h3 className="mt-1 text-[17px] font-semibold text-ink">{p.name}</h3>
      {p.note && <p className="mt-1 text-[14px] text-ink-2">{p.note}</p>}

      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-[13px] sm:grid-cols-3">
        {COST_NAMES.filter(([k]) => c[k] != null).map(([k, name, kind]) => (
          <div key={k}>
            <dt className="text-ink-3">{name}</dt>
            <dd className="font-medium text-ink">{kind === "money" ? money(c[k]!) : kind === "pct" ? `${c[k]}%` : c[k]!.toLocaleString("en-US")}</dd>
          </div>
        ))}
        <div>
          <dt className="text-ink-3">Landed cost</dt>
          <dd className="font-medium text-ink">{money(p.check.landedCost)}</dd>
        </div>
        {p.check.cashForOrder != null && (
          <div>
            <dt className="text-ink-3">Cash for one order</dt>
            <dd className="font-medium text-ink">{money(p.check.cashForOrder)}</dd>
          </div>
        )}
      </dl>

      <div className="mt-3 overflow-x-auto rounded-xl border border-line">
        <table className="w-full min-w-[420px] text-left text-[14px]">
          <thead className="bg-subtle text-[12px] text-ink-3">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">Price</th>
              <th scope="col" className="px-3 py-2 font-medium">Cost per sale</th>
              <th scope="col" className="px-3 py-2 font-medium">Profit</th>
              <th scope="col" className="px-3 py-2 font-medium">Margin</th>
              {hasAds && <th scope="col" className="px-3 py-2 font-medium">After ads</th>}
              {hasPayback && <th scope="col" className="px-3 py-2 font-medium">Sales to repay order</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {p.check.results.map((r) => (
              <tr key={r.price} className={r.problems.length ? "text-danger" : "text-ink"}>
                <th scope="row" className="px-3 py-2 font-semibold">
                  {money(r.price)}
                </th>
                <td className="px-3 py-2">{cents(r.costPerSale)}</td>
                <td className="px-3 py-2">{cents(r.profit)}</td>
                <td className="px-3 py-2">{r.marginPct}%</td>
                {hasAds && <td className="px-3 py-2">{r.afterAds != null ? cents(r.afterAds) : "–"}</td>}
                {hasPayback && <td className="px-3 py-2">{r.paybackUnits != null ? r.paybackUnits.toLocaleString("en-US") : "–"}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {Object.keys(p.check.priceFor).length > 0 && (
        <p className="mt-2 text-[13px] text-ink-2">
          Price for a gross margin of{" "}
          {Object.entries(p.check.priceFor)
            .map(([m, v]) => `${m}: ${money(v)}`)
            .join(" · ")}
        </p>
      )}
      {notes.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-[13px]">
          {notes.map((n) => (
            <li key={n.key} className={n.bad ? "text-danger" : "text-ink-2"}>
              {n.text}
            </li>
          ))}
        </ul>
      )}
      {p.mine && p.usesBrandCosts && <p className="mt-2 text-[13px] text-ink-3">Uses the brand&rsquo;s private product cost, so it can&rsquo;t be shared.</p>}
      {p.mine && <PlanActions brandId={brandId} planId={p.id} shared={!!p.sharedAt} canShare={!p.usesBrandCosts} />}
    </li>
  );
}
