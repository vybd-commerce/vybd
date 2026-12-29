import { applyWorkEvent } from "@/lib/jobs";
import { WEBHOOK_HEADERS, WebhookEvent, WebhookEventName, verifyWork } from "@/lib/work";

/**
 * vybd-work → app (its CONTRACT.md §5). Signed with AGENT_WEBHOOK_SECRET, deduped on X-Vybd-Delivery. Any 2xx stops
 * vybd-work's retries; 503 asks it to come back (the job isn't linked to its engagement yet). Unknown events and
 * fields are ignored, as the contract asks.
 */
export async function POST(req: Request) {
  const secret = process.env.AGENT_WEBHOOK_SECRET;
  if (!secret) return Response.json({ error: { code: "unavailable", message: "Webhooks aren't set up" } }, { status: 503 });
  const body = await req.text();
  if (!verifyWork(secret, body, req.headers.get(WEBHOOK_HEADERS.signature))) {
    return Response.json({ error: { code: "unauthorized", message: "Bad or stale signature" } }, { status: 401 });
  }
  const delivery = req.headers.get(WEBHOOK_HEADERS.delivery);
  if (!delivery) return Response.json({ error: { code: "invalid", message: "Missing delivery id" } }, { status: 400 });
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return Response.json({ error: { code: "invalid", message: "Body isn't JSON" } }, { status: 400 });
  }
  const name = WebhookEventName.safeParse((json as { event?: unknown })?.event);
  if (!name.success) return Response.json({ ignored: true });
  const event = WebhookEvent.safeParse(json);
  if (!event.success) return Response.json({ error: { code: "invalid", message: "Body doesn't match the contract" } }, { status: 400 });
  const result = await applyWorkEvent(delivery, event.data);
  if (result === "retry") return Response.json({ error: { code: "unavailable", message: "Job not linked yet" } }, { status: 503 });
  return Response.json({ received: true, result });
}
