import "server-only";
import Stripe from "stripe";
import { appUrl } from "@/lib/core";

let client: Stripe | null = null;

export function stripeConfigured() {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}

export function stripe(): Stripe {
  if (!process.env.STRIPE_SECRET_KEY) throw new Error("STRIPE_SECRET_KEY is not set");
  return (client ??= new Stripe(process.env.STRIPE_SECRET_KEY));
}

/** Without Stripe keys, and never in production, payment goes through a local test checkout page. */
export function devCheckoutAllowed() {
  return !stripeConfigured() && process.env.NODE_ENV !== "production";
}

/** A one-off Stripe Checkout for a quoted job (test mode with a test key). Returns its id and where to send the owner. */
export async function createCheckout(input: {
  job: { id: string; brandId: string; priceCents: number };
  brandName: string;
  title: string;
  back: string;
  devId: string;
}): Promise<{ id: string; url: string }> {
  if (devCheckoutAllowed()) return { id: input.devId, url: `${appUrl()}/brands/${input.job.brandId}/jobs/${input.job.id}/checkout` };
  const session = await stripe().checkout.sessions.create({
    mode: "payment",
    line_items: [
      {
        quantity: 1,
        price_data: { currency: "usd", unit_amount: input.job.priceCents, product_data: { name: `${input.title}: ${input.brandName}`.slice(0, 250) } },
      },
    ],
    metadata: { jobId: input.job.id, brandId: input.job.brandId },
    payment_intent_data: { metadata: { jobId: input.job.id } },
    success_url: `${input.back}?paid=1`,
    cancel_url: input.back,
  });
  if (!session.url) throw new Error("Stripe returned no checkout address");
  return { id: session.id, url: session.url };
}
