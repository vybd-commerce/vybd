import "server-only";
import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { MemberRole } from "@/lib/contracts";
import { redactSecrets } from "@/lib/core";
import { approvals, runner } from "@/lib/system";
import { teamView } from "../team";
import { memberCtx } from "../web";
import { CARD_HTML, CARD_MIME, CARD_URIS } from "./html";
import { verifyPress, type CardPress } from "./token";
import { brandCard, reviewCard, type BrandCard, type ReviewCard } from "./views";

type Brand = { id: string; name: string; role: MemberRole };
type Deps = {
  p: { userId: string; clientId: string; clientName?: string | null; scopes: readonly string[]; cardButtons?: boolean };
  /** The brand a call is about, or the error to send back. */
  pickBrand: (id: string | undefined) => Promise<Brand | CallToolResult>;
  brandParam: z.ZodType<string | undefined>;
};

const text = (t: string) => ({ type: "text" as const, text: redactSecrets(t).text });
const fail = (t: string): CallToolResult => ({ isError: true, content: [text(t)] });
const isResult = (b: Brand | CallToolResult): b is CallToolResult => "content" in b;

/**
 * The cards, and the two tools only their buttons call. A decision needs all of: an app whose return address is
 * Claude's or ChatGPT's (cardButtons), the brand:approve scope, a token from a card we drew for this person, and the
 * owner's role, checked again when it is decided.
 */
export function registerCards(server: McpServer, { p, pickBrand, brandParam }: Deps) {
  const press = p.cardButtons && p.scopes.includes("brand:approve") ? { clientId: p.clientId } : null;
  const reply = (summary: string, view: BrandCard | ReviewCard): CallToolResult => ({ content: [text(summary)], _meta: { "vybd/view": view } });
  const showsCard = (uri: string) => ({ ui: { resourceUri: uri }, "ui/resourceUri": uri });

  for (const [name, uri] of Object.entries(CARD_URIS)) {
    server.registerResource(`vybd-${name}-card`, uri, { mimeType: CARD_MIME }, async () => ({
      contents: [{ uri, mimeType: CARD_MIME, text: CARD_HTML, _meta: { ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] }, permissions: { clipboardWrite: {} } } } }],
    }));
  }

  server.registerTool(
    "show_brand",
    {
      title: "Show the brand",
      description:
        "Show the brand as a card in the chat: what's decided, what's missing, who's on the team and what to do next. " +
        "Use it when someone says 'show me our brand', 'how is it going' or 'what's next', and once after creating a brand. " +
        "The person can see the card, so don't repeat it. To work with the brand's details yourself, use get_brand_context.",
      inputSchema: { brandId: brandParam },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      _meta: showsCard(CARD_URIS.brand),
    },
    async ({ brandId }) => {
      const brand = await pickBrand(brandId);
      if (isResult(brand)) return brand;
      const ctx = await memberCtx(p.userId, brand.id);
      if (!ctx) return fail("That brand doesn't exist or this person isn't a member of it.");
      const v = await brandCard(ctx, brand, press);
      const facts = v.facts.map((f) => `${f.label}: ${f.value ?? "not decided"}`).join("\n");
      return reply(
        `${v.brand.name}\n${facts}\nStill to decide: ${v.missing.join(", ") || "nothing"}\nTeam: ${v.team.join(", ")}\nWaiting for approval: ${v.waiting}\nSuggested next: ${v.next.label}\nOn the web: ${v.url}`,
        v,
      );
    },
  );

  server.registerTool(
    "review_changes",
    {
      title: "Review waiting changes",
      description:
        "Show the changes waiting for the owner as a card, with the exact before and after and the owner's Approve and Reject buttons. " +
        "Call it once right after a change you proposed says it's waiting, and when someone asks what needs approval. " +
        "Only the person can decide, by pressing a button: never say you approved something.",
      inputSchema: { brandId: brandParam },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      _meta: showsCard(CARD_URIS.review),
    },
    async ({ brandId }) => {
      const brand = await pickBrand(brandId);
      if (isResult(brand)) return brand;
      const ctx = await memberCtx(p.userId, brand.id);
      if (!ctx) return fail("That brand doesn't exist or this person isn't a member of it.");
      const v = await reviewCard(ctx, brand, press);
      if (!v.total) return reply(`Nothing is waiting for approval on ${brand.name}.`, v);
      const list = v.items.map((i) => `- ${i.title}, asked by ${i.by}: ${[...i.lines.map((l) => l.label), ...i.picks.map((x) => x.title)].join(", ")}`).join("\n");
      return reply(
        `${v.total} waiting on ${brand.name}:\n${list}\n${v.isOwner ? `The person decides on the card. If they can't see one, they decide at ${v.url}` : "Only the brand's owner can decide."}`,
        v,
      );
    },
  );

  if (!press) return;
  const cardOnly = { ui: { visibility: ["app"] }, "openai/widgetAccessible": true, "openai/visibility": "private" };

  /** The brand and person behind a button press, or why it doesn't count. */
  async function pressed(token: string, act: CardPress["act"]) {
    const found = verifyPress(token, { act, userId: p.userId, clientId: p.clientId });
    if (found === "expired") return fail("This card was out of date, so it's been refreshed. Check it and press again.");
    if (found === "invalid") return fail("Only the person can do this, by pressing the button on the card.");
    const brand = await pickBrand(found.brandId);
    if (isResult(brand)) return brand;
    const ctx = await memberCtx(p.userId, brand.id);
    return ctx ? { found, brand, ctx } : fail("You're no longer on this brand's team.");
  }

  server.registerTool(
    "decide_approval",
    {
      title: "Approve or reject (card button)",
      description: "Used by the review card's buttons. Needs the card's own token, so it can't be called from the conversation.",
      inputSchema: {
        token: z.string().max(2000),
        decision: z.enum(["approved", "rejected"]),
        only: z.array(z.number().int().min(0)).max(200).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      _meta: cardOnly,
    },
    async ({ token, decision, only }) => {
      const who = await pressed(token, "decide");
      if ("content" in who) return who;
      const { found, brand, ctx } = who;
      try {
        const res = await approvals.decide(found.subject, decision, ctx, `On the card in ${p.clientName || "an AI app"}`, only && { only });
        const outcome = res.decision === "approved" ? res.outcome : null;
        const said =
          !outcome ? "Rejected. Nothing changed."
          : outcome.status === "done" ? "Approved and saved."
          : outcome.status === "failed" ? `Approved, but it couldn't be saved: ${outcome.error}`
          : outcome.status === "blocked" ? `Approved, but the brand's rules stopped it: ${outcome.reasons.join(" ")}`
          : outcome.status === "denied" ? `Approved, but it couldn't be saved: ${outcome.message}`
          : "Approved.";
        return reply(said, await reviewCard(ctx, brand, press));
      } catch (err) {
        const status = (err as { status?: number }).status;
        if (status && status < 500) return fail((err as Error).message);
        console.error("[mcp] decide_approval failed", err);
        return fail("Something went wrong on Vybd's side. Try again later.");
      }
    },
  );

  server.registerTool(
    "card_invite",
    {
      title: "Get the invite link (card button)",
      description: "Used by the brand card's Invite button. Needs the card's own token, so it can't be called from the conversation.",
      inputSchema: { token: z.string().max(2000) },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      _meta: cardOnly,
    },
    async ({ token }) => {
      const who = await pressed(token, "invite");
      if ("content" in who) return who;
      // A person pressing a button on our card, like the Team page: the same tool, rules and audit trail.
      const live = (await teamView(who.ctx)).sharedLink;
      if (!live) {
        const out = await runner.run("create_invite_link", {}, who.ctx, { idempotencyKey: randomUUID() });
        if (out.status === "pending_approval") return { content: [text("Asked the owner for an invite link. They approve it first.")] };
        if (out.status !== "done") return fail("Couldn't make an invite link. Try the Team page in Vybd.");
      }
      const link = live ?? (await teamView(who.ctx)).sharedLink;
      if (!link) return fail("Couldn't make an invite link. Try the Team page in Vybd.");
      return { content: [text("The invite link is on the card.")], _meta: { "vybd/invite": link.url } };
    },
  );
}
