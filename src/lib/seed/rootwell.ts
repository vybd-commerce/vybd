import type { ConnectorId, MemberRole } from "@/lib/contracts";
import type { ConnectorRecord } from "@/lib/connectors";
import type { BriefFields, KnowledgeSeed } from "@/lib/knowledge";

/**
 * Rootwell, the seed brand (docs/user-journey.md): an established candle brand with an owner, a marketer and an
 * ops lead. Every module tests against this one brand, team and data set
 * (tech doc rule 15). Data only: src/lib/seed/index.ts writes it.
 */

export const ROOTWELL_NAME = "Rootwell";

export type TeamKey = "owner" | "marketer" | "ops";
export const ROOTWELL_TEAM: Record<TeamKey, { name: string; emailLocal: string; role: MemberRole; jobTitle: string }> = {
  owner: { name: "Maya Okafor", emailLocal: "maya", role: "owner", jobTitle: "Founder" },
  marketer: { name: "Leo Brandt", emailLocal: "leo", role: "member", jobTitle: "Marketing lead" },
  ops: { name: "Sam Reyes", emailLocal: "sam", role: "member", jobTitle: "Operations lead" },
};

/** Version 2 of the brief: version 1 is the empty one every brand starts with. */
export const ROOTWELL_BRIEF: BriefFields = {
  oneLiner: "Plant-wax candles scented with real botanicals, for people who want a calm home without paraffin.",
  customer: "Renters and first-home owners aged 25 to 40 who buy candles as small, frequent treats and read labels.",
  problem: "Most candles burn paraffin and synthetic fragrance, and the clean ones are expensive or smell faint.",
  alternative: "Supermarket candles, or premium soy brands at $45 and up.",
  positioning: "Unlike paraffin candles, Rootwell burns clean plant wax; unlike premium soy brands, it costs $34.",
  competitors: ["Boy Smells", "P.F. Candle Co.", "Homesick"],
  price: "$34 per 8 oz candle",
  channels: ["Shopify store", "Local boutiques"],
  goals: "Launch the winter collection, find a second wick supplier, and reach 1,000 orders a month.",
  openQuestions: ["Should we sell refills?"],
};

export const ROOTWELL_BELIEFS = [
  { kind: "voice" as const, text: "Warm, plain, no hype" },
  { kind: "value" as const, text: "Only plant wax and real botanicals" },
  { kind: "rule" as const, text: "Never sell under $30", check: { type: "price_floor", minCents: 3000 } },
  { kind: "rule" as const, text: "Don't buy from Brightwick Co. (failed burn tests in 2025)", check: { type: "banned_supplier", names: ["Brightwick Co."] } },
];

/** Credits per seat each month on the Brand plan (docs/user-journey.md, step 1). */
export const CREDITS_PER_SEAT = 6000;

/** Knowledge already reviewed, at each visibility level, so search and visibility tests have something to find. */
export function rootwellKnowledge(ownerId: string, marketerId: string): KnowledgeSeed[] {
  return [
    {
      title: "Brand story",
      text: "Rootwell sells plant-wax candles poured in small batches in Oakland. Every scent comes from real botanicals.",
      origin: "Founder's notes, 2025",
      source: "document",
      trust: "trusted",
      visibility: "brand",
    },
    {
      title: "Winter collection plan",
      text: "The winter collection has three scents: cedar, smoked orange and fir. Launch is planned for the first week of November.",
      origin: "Planning call, 3 Sep",
      source: "document",
      trust: "trusted",
      visibility: "brand",
    },
    {
      title: "Cost sheet",
      text: "Unit cost per 8 oz candle is $9.80, including wax, wick, jar and label. Margin at $34 retail is 71%.",
      origin: "Cost sheet.xlsx",
      source: "product_record",
      trust: "trusted",
      visibility: "restricted",
    },
    {
      title: "Supplier brief for contributors",
      text: "We need a cotton or wood wick supplier who can ship 5,000 wicks a month to Oakland, with lead-free burn test reports.",
      source: "document",
      trust: "trusted",
      visibility: "shareable",
    },
    {
      title: "Maya's note",
      text: "Thinking about raising the price of the cedar candle to $36 after the holidays.",
      source: "note",
      trust: "internal",
      visibility: "private",
      ownerId,
    },
    {
      title: "Leo's note",
      text: "Customers keep asking for a refill pouch; Boy Smells doesn't offer one.",
      source: "note",
      trust: "internal",
      visibility: "private",
      ownerId: marketerId,
    },
  ];
}

/** What each connected source returns on sync (M6 fake). Drive is connected; Shopify connects during onboarding. */
export const ROOTWELL_SOURCES: Partial<Record<ConnectorId, ConnectorRecord[]>> = {
  google_drive: [
    { key: "drive:pitch", title: "Pitch deck notes", text: "Rootwell sells clean-burning candles to renters who care what they breathe. Customers are renters aged 25 to 40." },
    { key: "drive:pricing", title: "Pricing memo", text: "Retail price is $34 per candle; wholesale is $17 to boutiques." },
  ],
  shopify: [
    { key: "shopify:cedar", title: "Cedar candle (8 oz)", text: "Cedar candle, 8 oz, plant wax, $34. 412 in stock." },
    { key: "shopify:orange", title: "Smoked orange candle (8 oz)", text: "Smoked orange candle, 8 oz, plant wax, $34. 268 in stock." },
  ],
};
