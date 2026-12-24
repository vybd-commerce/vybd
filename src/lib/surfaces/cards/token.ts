import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Proof that a button press came from a card we rendered for this person, in this app, for this one thing. It travels
 * only in a tool result's _meta, which hosts give to the card and keep from the model. So a model that calls the
 * card's tools by itself has nothing valid to send. The caller's session, role and scopes are still checked.
 */

export const CARD_TOKEN_TTL_S = 30 * 60;

export type CardPress = {
  /** What the button does. */
  act: "decide" | "invite";
  /** The approval (decide) or the brand (invite). */
  subject: string;
  brandId: string;
  userId: string;
  clientId: string;
};

const mac = (body: string) => {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not set");
  return createHmac("sha256", secret).update(`vybd:card-press:v1:${body}`).digest();
};

export function signPress(press: CardPress, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ ...press, exp: Math.floor(now / 1000) + CARD_TOKEN_TTL_S })).toString("base64url");
  return `${body}.${mac(body).toString("base64url")}`;
}

/** The press, when the token is ours, for this act, person and app, and still fresh. */
export function verifyPress(token: string, who: Pick<CardPress, "act" | "userId" | "clientId">, now = Date.now()): CardPress | "invalid" | "expired" {
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return "invalid";
  const want = mac(body);
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return "invalid";
  const { exp, ...press } = JSON.parse(Buffer.from(body, "base64url").toString()) as CardPress & { exp: number };
  if (press.act !== who.act || press.userId !== who.userId || press.clientId !== who.clientId) return "invalid";
  return exp * 1000 > now ? press : "expired";
}
