import type { ActivityItem } from "@/lib/surfaces";

/** Plain names for tools, as a person would say them. */
const TOOL_NOUNS: Record<string, string> = {
  get_brand_context: "the brand context",
  get_brief: "the brief",
  propose_brief_edit: "a brief edit (draft)",
  update_brief: "a brief edit",
  fetch_url: "a web page",
  list_brands: "the brand list",
};
const TOOL_TITLES: Record<string, string> = {
  update_brief: "Edit the brand brief",
};

export const toolNoun = (tool: string | null) => (tool ? (TOOL_NOUNS[tool] ?? tool.replace(/_/g, " ")) : "an action");
export const toolTitle = (tool: string) => TOOL_TITLES[tool] ?? `Run ${toolNoun(tool)}`;

export const SURFACE_NAMES: Record<string, string> = { web: "the web app", mcp: "Claude (MCP)", worker: "a background job", slack: "Slack" };

/** What happened, after the actor's name: "approved a brief edit". */
export function describe(a: ActivityItem): string {
  const what = toolNoun(a.tool);
  const r = a.refs;
  switch (a.event) {
    case "identity.brand.created":
      return "created the brand";
    case "core.tool.called":
      return `read ${what}`;
    case "core.action.proposed":
      return `asked to make ${what}; it needs approval`;
    case "core.action.executed":
      return r.approved ? `made ${what}, after approval` : `made ${what}`;
    case "core.action.blocked":
      return `was stopped by the brand's rules from making ${what}`;
    case "core.action.failed":
      return `tried to make ${what}, but it failed`;
    case "policy.approval.approved":
      return `approved ${what}`;
    case "policy.approval.rejected":
      return `rejected ${what}`;
    case "policy.approval.expired":
      return `let the request for ${what} expire`;
    case "runtime.run.started":
      return "started working on a message";
    case "runtime.run.done":
      return "replied";
    case "runtime.run.waiting":
      return "paused to wait for approval";
    case "runtime.run.resumed":
      return "picked up again after a decision";
    case "runtime.run.failed":
      return "stopped with an error";
    case "runtime.run.cancelled":
      return "was stopped";
    case "runtime.run.tainted":
      return "read outside content, so its changes now need approval";
    case "runtime.run.output_guarded": {
      const parts = [
        Number(r.linksRemoved) ? `${r.linksRemoved} link${Number(r.linksRemoved) > 1 ? "s" : ""}` : "",
        Number(r.imagesRemoved) ? `${r.imagesRemoved} image${Number(r.imagesRemoved) > 1 ? "s" : ""}` : "",
        Array.isArray(r.secretsRemoved) && r.secretsRemoved.length ? `${r.secretsRemoved.length} secret${r.secretsRemoved.length > 1 ? "s" : ""}` : "",
      ].filter(Boolean);
      return `had ${parts.join(", ") || "something"} removed from a reply`;
    }
    default:
      return a.event;
  }
}

export function timeAgo(d: Date, now = new Date()): string {
  const s = Math.max(0, Math.round((now.getTime() - d.getTime()) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export function timeLeft(until: Date, now = new Date()): string {
  const h = Math.round((until.getTime() - now.getTime()) / 3_600_000);
  if (h >= 48) return `${Math.round(h / 24)} days`;
  if (h >= 1) return `${h} hours`;
  return "less than an hour";
}

export const clock = (d: Date) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

export function dayLabel(d: Date, now = new Date()): string {
  const day = (x: Date) => x.toDateString();
  if (day(d) === day(now)) return "Today";
  if (day(d) === day(new Date(now.getTime() - 86_400_000))) return "Yesterday";
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
}
