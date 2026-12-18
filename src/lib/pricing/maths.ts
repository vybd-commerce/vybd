/**
 * Unit economics in plain arithmetic: no model, no guesses. Every amount is in the brand's currency, per unit unless
 * named otherwise. Pure, so it's tested without a database.
 */

/** Unshared price plans left untouched are deleted this long after their last change. */
export const PLAN_KEEP_DAYS = 60;
/** Gross margins people usually price a product brand at; the prices for each are given back. */
export const TARGET_MARGINS = [50, 60, 70] as const;

export interface CostInputs {
  /** What one unit costs to make or buy, before shipping it to you. */
  unitCost: number;
  /** Units in one production order (the minimum order). */
  orderUnits?: number | null;
  /** Shipping the whole order to you. */
  freightPerOrder?: number | null;
  /** Import duty, as a percent of the unit cost. */
  dutyPct?: number | null;
  /** Packaging, packing and the shipping you pay, per sale. */
  perSaleCost?: number | null;
  /** Payment or marketplace fees, as a percent of the price. */
  feePct?: number | null;
  /** Fixed fee per sale, e.g. 0.30. */
  feeFixed?: number | null;
  /** What ads cost per sale (customer acquisition cost). */
  adCostPerSale?: number | null;
}

export interface PriceResult {
  price: number;
  costPerSale: number;
  profit: number;
  marginPct: number;
  /** Profit after ads, when an ad cost was given. */
  afterAds?: number;
  /** Sales needed to earn back the cash for one order. */
  paybackUnits?: number;
  /** Must be fixed: breaks a brand rule or loses money. */
  problems: string[];
  /** Worth a look. */
  flags: string[];
}

export interface PriceCheck {
  landedCost: number;
  /** Cash one production order ties up. */
  cashForOrder?: number;
  /** The price needed for each target gross margin. */
  priceFor: Record<string, number>;
  results: PriceResult[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const money = (n: number) => `$${n.toFixed(n % 1 ? 2 : 0)}`;

/** Landed cost: the unit cost with duty, plus its share of the order's freight. */
export function landedCostOf(c: CostInputs) {
  const freight = c.freightPerOrder && c.orderUnits ? c.freightPerOrder / c.orderUnits : 0;
  return c.unitCost * (1 + (c.dutyPct ?? 0) / 100) + freight;
}

export function checkPrices(prices: number[], c: CostInputs, floor: number | null): PriceCheck {
  const landed = landedCostOf(c);
  const feeRate = (c.feePct ?? 0) / 100;
  const fixed = landed + (c.perSaleCost ?? 0) + (c.feeFixed ?? 0);
  const cashForOrder = c.orderUnits ? r2(c.orderUnits * landed) : undefined;

  const priceFor: Record<string, number> = {};
  for (const m of TARGET_MARGINS) {
    const room = 1 - feeRate - m / 100;
    if (room > 0) priceFor[`${m}%`] = r2(fixed / room);
  }

  const results = prices.map((price) => {
    const costPerSale = fixed + price * feeRate;
    const profit = price - costPerSale;
    const marginPct = Math.round((profit / price) * 1000) / 10;
    const afterAds = c.adCostPerSale != null ? profit - c.adCostPerSale : undefined;
    const earns = afterAds ?? profit;
    const problems: string[] = [];
    const flags: string[] = [];
    if (floor != null && price < floor) problems.push(`Under the brand's ${money(floor)} price floor`);
    if (profit <= 0) problems.push(`Loses ${money(r2(-profit))} on every sale`);
    else {
      if (marginPct < 50) flags.push(`${marginPct}% gross margin leaves little for ads, returns and discounts`);
      if (afterAds != null && afterAds <= 0) flags.push(`Loses ${money(r2(-afterAds))} per sale after ads`);
    }
    return {
      price,
      costPerSale: r2(costPerSale),
      profit: r2(profit),
      marginPct,
      ...(afterAds != null ? { afterAds: r2(afterAds) } : {}),
      ...(cashForOrder != null && earns > 0 ? { paybackUnits: Math.ceil(cashForOrder / earns) } : {}),
      problems,
      flags,
    };
  });

  return { landedCost: r2(landed), ...(cashForOrder != null ? { cashForOrder } : {}), priceFor, results };
}
