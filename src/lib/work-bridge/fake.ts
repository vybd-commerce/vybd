import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Ctx, WorkBridge, WorkOrder } from "@/lib/contracts";
import { ForbiddenError, InvalidStateError, NotFoundError } from "@/lib/core";
import type { FakeKnowledge } from "@/lib/knowledge";

/**
 * M8 fake (P0-17): vybd-work in memory. postGig() shares only items marked shareable and freezes a copy of them
 * (contributors never see later edits or anything else). handleWebhook() checks the HMAC signature, ignores a
 * delivery it has already handled, and files evidence in M2 as outside content: external trust, restricted.
 */

/** The signature vybd-work sends: hex HMAC-SHA256 of the raw body. */
export const signWebhook = (body: string, secret: string) => createHmac("sha256", secret).update(body).digest("hex");

const webhookBody = z.object({
  deliveryId: z.string().min(1),
  gigId: z.string().min(1),
  event: z.enum(["accepted", "evidence", "completed", "cancelled"]),
  evidence: z.object({ title: z.string().max(200), text: z.string().max(50_000) }).optional(),
});
export type WorkWebhook = z.infer<typeof webhookBody>;

export type GigStatus = "posted" | "accepted" | "completed" | "cancelled";

export interface Gig {
  gigId: string;
  brandId: string;
  postedBy: Ctx;
  order: WorkOrder;
  /** Frozen copies of what was shared, as the contributor sees it. */
  snapshot: { itemId: string; title: string; text: string }[];
  status: GigStatus;
  evidenceItemIds: string[];
}

export interface FakeWorkBridge extends WorkBridge {
  gig(gigId: string, ctx: Ctx): Gig;
}

export function createFakeWorkBridge(deps: { knowledge: FakeKnowledge; secret: string }): FakeWorkBridge {
  const gigs = new Map<string, Gig>();
  const delivered = new Set<string>();

  return {
    async postGig(order, ctx) {
      if (!order.title.trim() || !order.brief.trim()) throw new InvalidStateError("A gig needs a title and a brief");
      if (!Number.isInteger(order.budgetCents) || order.budgetCents <= 0) throw new InvalidStateError("A gig needs a budget");
      const snapshot = order.sharedItemIds.map((id) => {
        const item = deps.knowledge.find(id, ctx);
        if (!item) throw new NotFoundError("A shared item wasn't found");
        if (item.visibility !== "shareable") throw new ForbiddenError(`"${item.title}" isn't marked shareable, so it can't go to a contributor`);
        return { itemId: item.id, title: item.title, text: item.text };
      });
      const gigId = randomUUID();
      gigs.set(gigId, { gigId, brandId: ctx.brandId, postedBy: ctx, order: structuredClone(order), snapshot, status: "posted", evidenceItemIds: [] });
      return { gigId };
    },

    async handleWebhook(body, signature) {
      const expected = Buffer.from(signWebhook(body, deps.secret), "hex");
      const given = Buffer.from(signature, "hex");
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new ForbiddenError("Bad webhook signature");
      const msg = webhookBody.parse(JSON.parse(body));
      if (delivered.has(msg.deliveryId)) return;
      const gig = gigs.get(msg.gigId);
      if (!gig) throw new NotFoundError("Gig not found");
      if (msg.event === "evidence" && msg.evidence) {
        const { itemId } = await deps.knowledge.addKnowledge(
          { title: msg.evidence.title, text: msg.evidence.text, source: "document", trust: "external", visibility: "restricted" },
          gig.postedBy,
        );
        gig.evidenceItemIds.push(itemId);
      }
      if (msg.event === "accepted" || msg.event === "completed" || msg.event === "cancelled") gig.status = msg.event;
      delivered.add(msg.deliveryId);
    },

    gig(gigId, ctx) {
      const gig = gigs.get(gigId);
      if (!gig || gig.brandId !== ctx.brandId) throw new NotFoundError("Gig not found");
      return gig;
    },
  };
}
