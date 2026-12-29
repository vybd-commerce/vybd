import type Stripe from "stripe";
import { markJobPaid, postPendingWork, stripe } from "@/lib/jobs";

/** Stripe → job: a paid Checkout starts the job. Signed with STRIPE_WEBHOOK_SECRET; repeats are harmless. */
export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return new Response("Webhook secret not configured", { status: 503 });
  const signature = req.headers.get("stripe-signature");
  if (!signature) return new Response("Missing signature", { status: 400 });
  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(await req.text(), signature, secret);
  } catch {
    return new Response("Invalid signature", { status: 400 });
  }
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    const session = event.data.object;
    const jobId = session.metadata?.jobId;
    if (jobId && session.payment_status === "paid") {
      const intent = typeof session.payment_intent === "string" ? session.payment_intent : (session.payment_intent?.id ?? null);
      const result = await markJobPaid(jobId, session.id, intent);
      if (result === "mismatch" || result === "not_found") console.warn(`[stripe] checkout ${session.id} for job ${jobId}: ${result}`);
      // Vybd Work jobs go to vybd-work now; the worker's sweep retries if it's down.
      if (result === "ok") await postPendingWork().catch((err) => console.warn("[work] post after payment failed", err));
    }
  }
  return Response.json({ received: true });
}
