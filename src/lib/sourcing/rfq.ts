/**
 * A request for quote, composed from the facts the person's Claude gathered: no model. The person edits and sends it
 * themselves; Vybd never contacts a supplier. Pure.
 */

export interface RfqInput {
  brand: string;
  sender: string;
  supplier: string;
  /** What the brand wants made or bought, in a line. */
  need: string;
  /** Size, material, finish, packaging: one item each. */
  specs?: string[];
  /** Quantities to price, e.g. [500, 1000, 2500]. */
  quantities: number[];
  targetUnitCost?: number | null;
  /** When the brand needs the first order, e.g. "by 1 May". */
  neededBy?: string | null;
  /** Extra questions beyond the standard ones. */
  questions?: string[];
}

export const STANDARD_QUESTIONS = [
  "Your unit price at each quantity, and what it includes",
  "Your minimum order quantity",
  "Lead time from order to shipping, for samples and for production",
  "Sample cost, and whether it's credited against a first order",
  "Payment terms (deposit and balance)",
  "Shipping terms and where you ship from",
  "Certifications or test reports for the materials",
];

export function composeRfq(r: RfqInput) {
  const qty = r.quantities.map((q) => q.toLocaleString("en-US")).join(", ");
  const lines = [
    `Hello ${r.supplier} team,`,
    "",
    `I'm ${r.sender} from ${r.brand}. We're looking for a supplier for ${r.need}, and we'd like a quote.`,
    "",
    ...(r.specs?.length ? ["What we need:", ...r.specs.map((s) => `- ${s}`), ""] : []),
    `Quantities to price: ${qty} units.`,
    ...(r.targetUnitCost != null ? [`Our target is around $${r.targetUnitCost.toFixed(2)} per unit.`] : []),
    ...(r.neededBy ? [`We'd need the first order ${r.neededBy}.`] : []),
    "",
    "Could you tell us:",
    ...[...STANDARD_QUESTIONS, ...(r.questions ?? [])].map((q, n) => `${n + 1}. ${q}`),
    "",
    "Thank you, and we look forward to hearing from you.",
    "",
    r.sender,
    r.brand,
  ];
  return { title: `Request for quote: ${r.need}`, body: lines.join("\n") };
}
