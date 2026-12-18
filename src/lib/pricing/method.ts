import "server-only";
import { PLAN_KEEP_DAYS } from "./maths";

/** What price_check hands Claude before any maths: costs tokens only in conversations about price. */
export const PRICING_METHOD = [
  "Get real costs, not guesses: the supplier's unit price and minimum order, freight for the whole order, duty, packaging, " +
    "the shipping the brand pays per sale, payment or marketplace fees (e.g. 2.9% + 0.30), and what ads cost per sale if known. " +
    "Ask the person for any you don't have, and say which numbers are estimates.",
  "Run price_check with 2 to 5 prices to compare. Our server does the maths: landed cost, profit and margin per sale, profit after ads, " +
    "the cash one order ties up and how many sales earn it back, and the price for 50, 60 and 70% margin. Don't redo it yourself.",
  "Explain the trade-off in plain words (margin vs. what customers pay for similar products) and recommend a price. " +
    "Never recommend one under the price floor.",
  "Offer to save_price_plan the one they like. To change a product's price, use update_product; the owner approves it.",
  `Plans are private; the person can share one on the Prices page. Unshared plans left untouched for ${PLAN_KEEP_DAYS} days are deleted.`,
].join("\n");
