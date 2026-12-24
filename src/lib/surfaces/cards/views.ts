import "server-only";
import type { Ctx } from "@/lib/contracts";
import { TOOL_TITLES } from "@/lib/contracts";
import { appUrl, withBrand } from "@/lib/core";
import { manageableRoles, teamMembers } from "@/lib/identity";
import { BRIEF_LABELS, REQUIRED_FOR_USABLE } from "@/lib/knowledge";
import { approvalsView, brainView } from "../web";
import { signPress } from "./token";

/** What the cards draw. Plain data, already worded: the card only lays it out, as text. */

export type Line = { label: string; from: string | null; to: string | null };
export type Choice = { n: number; title: string; text: string; full: string | null; meta: string; alerts: string[]; off: boolean };
export type ReviewItem = {
  id: string;
  title: string;
  by: string;
  note: string | null;
  reasons: string[];
  alerts: string[];
  lines: Line[];
  picks: Choice[];
  /** The owner may leave some of the picks out. */
  choose: boolean;
  /** Why Approve is off, when a step has to come first. */
  blocked: string | null;
  token: string | null;
};
export type ReviewCard = { card: "review"; at: number; brand: { id: string; name: string }; total: number; items: ReviewItem[]; isOwner: boolean; url: string };
export type BrandCard = {
  card: "brand";
  at: number;
  brand: { id: string; name: string };
  facts: { label: string; value: string | null }[];
  missing: string[];
  team: string[];
  waiting: number;
  next: { label: string; say: string };
  invite: { token: string | null; url: string } | null;
  url: string;
};

/** Requests on one card. The rest follow as these are decided. */
const MAX_ITEMS = 10;
const MISSING = "What this is about no longer exists. Approving it will fail; reject it.";

type Item = Awaited<ReturnType<typeof approvalsView>>["items"][number];
const line = (label: string, to: string | null, from: string | null = null): Line => ({ label, from, to });

/** One waiting request in the card's words. Same content as the web page's cards, from the same data. */
function describe(i: Item): Pick<ReviewItem, "alerts" | "lines" | "picks" | "blocked"> {
  const out = { alerts: [] as string[], lines: [] as Line[], picks: [] as Choice[], blocked: null as string | null };
  const r = i.research;
  const k = i.knowledge;
  const p = i.product;
  const s = i.supplier;
  const b = i.belief;
  if (r) {
    out.picks = r.claims.map((c, n) => ({
      n,
      title: c.claim,
      text: `“${c.quote}”`,
      full: null,
      meta: [c.subject, c.field, c.site, c.sourceDate && `dated ${c.sourceDate}`, c.sources >= 2 ? `${c.sources} websites agree` : "one source"].filter(Boolean).join(" · "),
      alerts: [
        ...(c.struck ? ["Struck in the second look: it can’t be added."] : c.needsSecondLook ? ["Flagged by our checks."] : []),
        ...c.clashesWith.map((x) => `The brain already says: “${x}”.`),
      ],
      off: c.struck,
    }));
    if (r.secondLook === "needed" && !r.review) out.blocked = "Waiting for a teammate’s second look at the flagged claims.";
    if (r.secondLook === "no_teammate") out.alerts.push("Nobody else could give the flagged claims a second look, so check them yourself.");
    if (r.review) out.alerts.push(`${r.review.by} gave the flagged claims a second look${r.review.struck ? ` and struck ${r.review.struck}` : ""}.`);
  } else if (i.setting) {
    out.lines = [line("What", i.setting.name), ...i.setting.changes];
    if (i.setting.lessProtection) out.alerts.push(i.setting.lessProtection);
  } else if (b) {
    if (b.kind === "missing") out.alerts.push(MISSING);
    else {
      out.lines = b.kind === "add" ? [line(`New ${b.beliefKind}`, b.text), line("Enforced", b.enforced ?? "No, AIs are asked to follow it")] : [line("Belief", b.title), ...b.changes];
      out.alerts.push(...b.effects);
    }
  } else if (s) {
    if (s.kind === "missing") out.alerts.push(MISSING);
    else if (s.kind === "hidden") out.alerts.push("A change to the brand’s suppliers. Only the owner and admins see the details.");
    else if (s.kind === "create") out.lines = [line("New supplier", s.name), ...s.facts.map((f) => line("Detail", f))];
    else if (s.kind === "update") out.lines = [line("Supplier", s.title), ...s.changes];
    else {
      out.lines = [line("Delete supplier", null, s.title)];
      if (s.variants) out.alerts.push(`It supplies ${s.variants} product variant${s.variants === 1 ? "" : "s"}; those stay.`);
    }
  } else if (p) {
    if (p.kind === "missing") out.alerts.push(MISSING);
    else if (p.kind === "create")
      out.lines = [
        line("New product", p.title),
        ...p.facts.map((f) => line("Detail", f)),
        ...p.variants.map((v) => line(v.title === "Default" ? "Price" : v.title, [`${v.price} ${p.currency}`, v.sku && `SKU ${v.sku}`, v.stock !== null && `${v.stock} in stock`].filter(Boolean).join(" · "))),
      ];
    else if (p.kind === "update") out.lines = [line("Product", p.title), ...p.changes];
    else out.lines = [line("Delete product", null, `${p.title} (${p.variants} variant${p.variants === 1 ? "" : "s"})`)];
  } else if (k) {
    if (k.kind === "missing") out.alerts.push(MISSING);
    else if (k.kind === "add")
      out.picks = k.items.map((it, n) => ({
        n,
        title: it.title,
        text: it.text,
        full: it.fullText,
        meta: [it.visibility, it.origin && `from ${it.origin}`, it.checkBy && `check again by ${it.checkBy}`].filter(Boolean).join(" · "),
        alerts: [
          ...(it.replaces ? [`Replaces “${it.replaces}”.`] : []),
          ...(it.unchecked ? ["Sources not checked: its facts and prices may be wrong or out of date."] : []),
          ...(it.similar.length ? [`Similar items already there: ${it.similar.map((x) => `“${x.title}”`).join(", ")}.`] : []),
          ...(it.fullText && it.chars > it.fullText.length ? [`Only the first ${it.fullText.length.toLocaleString("en-US")} of ${it.chars.toLocaleString("en-US")} characters are shown here.`] : []),
        ],
        off: false,
      }));
    else if (k.kind === "delete") out.lines = [line("Delete, with all its versions", null, [k.title, k.excerpt].filter(Boolean).join("\n"))];
    else out.lines = [line("Item", k.title), ...k.changes];
  } else if (i.changes) {
    out.lines = i.changes.map((c) => line(c.label, c.to, c.from));
  } else {
    out.lines = Object.entries(i.input).filter(([key]) => key !== "reason").map(([key, v]) => line(key, typeof v === "string" ? v : JSON.stringify(v)));
  }
  if (i.tainted) out.alerts.push("This came from a run that read outside content (a web page). Check it carefully.");
  return out;
}

/** Everything waiting that this person may see. Buttons need a token, so only an owner in a trusted app gets them. */
export async function reviewCard(ctx: Ctx, brand: { id: string; name: string }, press: { clientId: string } | null): Promise<ReviewCard> {
  const view = await approvalsView(ctx);
  return {
    card: "review",
    at: Date.now(),
    brand: { id: brand.id, name: brand.name },
    total: view.items.length,
    isOwner: view.canDecide,
    url: `${appUrl()}/brands/${brand.id}/approvals`,
    items: view.items.slice(0, MAX_ITEMS).map((i) => {
      const d = describe(i);
      return {
        id: i.approvalId,
        title: TOOL_TITLES[i.tool] ?? i.tool.replace(/_/g, " "),
        by: i.byPerson ? i.requestedByName : `${i.requestedByName}’s AI`,
        note: typeof i.input.reason === "string" && i.input.reason.trim() ? i.input.reason : null,
        reasons: i.reasons,
        ...d,
        choose: d.picks.filter((x) => !x.off).length > 1,
        token:
          press && view.canDecide
            ? signPress({ act: "decide", subject: i.approvalId, brandId: brand.id, userId: ctx.principalId, clientId: press.clientId })
            : null,
      };
    }),
  };
}

export async function brandCard(ctx: Ctx, brand: { id: string; name: string }, press: { clientId: string } | null): Promise<BrandCard> {
  const [view, team] = await Promise.all([
    brainView(ctx),
    withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, (tx) => teamMembers(tx, ctx.brandId)),
  ]);
  const fields = new Map(view.brief.fields.map((f) => [f.key, f.value]));
  const required = REQUIRED_FOR_USABLE.filter((k) => !fields.get(k));
  const missing = view.brief.fields.filter((f) => !f.value && f.key !== "openQuestions").map((f) => f.label);
  const owner = ctx.role === "owner";
  const n = view.pendingCount;
  const topic = required.length ? BRIEF_LABELS[required[0]] : missing[0];
  return {
    card: "brand",
    at: Date.now(),
    brand: { id: brand.id, name: view.brand.name },
    facts: (["oneLiner", "customer", "positioning"] as const).map((k) => ({ label: BRIEF_LABELS[k], value: fields.get(k) ?? null })),
    missing,
    team: team.map((m) => m.name || m.email || "Someone"),
    waiting: n,
    next:
      n && owner
        ? { label: `Review ${n} change${n === 1 ? "" : "s"}`, say: `Show me what's waiting for my approval on ${view.brand.name}.` }
        : topic
          ? { label: `Work on: ${topic}`, say: `Let's work on "${topic}" for ${view.brand.name}. Ask me one question at a time.` }
          : { label: "Plan what’s next", say: `What should we do next for ${view.brand.name}?` },
    invite: manageableRoles(ctx.role).length
      ? {
          token: press ? signPress({ act: "invite", subject: brand.id, brandId: brand.id, userId: ctx.principalId, clientId: press.clientId }) : null,
          url: `${appUrl()}/brands/${brand.id}/team`,
        }
      : null,
    url: `${appUrl()}/brands/${brand.id}`,
  };
}
