import type { ActivityItem } from "@/lib/surfaces";

/** Plain names for tools, as a person would say them. */
const TOOL_NOUNS: Record<string, string> = {
  get_brand_context: "the brand context",
  get_brief: "the brief",
  propose_brief_edit: "a brief edit (draft)",
  update_brief: "a brief edit",
  fetch_url: "a web page",
  list_brands: "the brand list",
  search_knowledge: "a knowledge search",
  get_knowledge_item: "a knowledge item",
  list_knowledge: "the knowledge list",
  add_knowledge: "a knowledge addition",
  update_knowledge_item: "a knowledge edit",
  delete_knowledge_item: "a knowledge deletion",
  find_products: "a product lookup",
  get_product: "a product",
  create_product: "a new product",
  update_product: "a product edit",
  delete_product: "a product deletion",
  set_approval_setting: "an approval setting change",
  list_beliefs: "the brand's beliefs",
  get_belief: "a belief",
  add_belief: "a new belief",
  update_belief: "a belief change",
  find_suppliers: "a supplier lookup",
  get_supplier: "a supplier",
  create_supplier: "a new supplier",
  update_supplier: "a supplier edit",
  delete_supplier: "a supplier deletion",
  invite_member: "an invite",
  create_invite_link: "a shared invite link",
  revoke_invite: "an invite cancellation",
  change_member_role: "a role change",
  remove_member: "a team removal",
  remember: "a private note",
  recall: "their private notes",
  update_memory: "a private note edit",
  forget: "a private note deletion",
  promote_memory: "a note shared with the brand",
  list_team: "the team list",
  list_tasks: "their tasks",
  get_task: "a task",
  add_task: "a task for themselves",
  assign_task: "a task for a teammate",
  update_task: "a task update",
  start_research: "the research method",
  save_research: "private research",
  list_research: "their research",
  check_research: "a research check",
  propose_to_brain: "research sent to the brain",
  set_research_reviewers: "the research reviewers",
  start_brainstorm: "a brainstorm started",
  save_ideas: "ideas saved",
  shortlist_idea: "ideas shortlisted",
  share_brainstorm: "a brainstorm shared",
  delete_brainstorm: "a brainstorm deleted",
  check_voice: "copy checked",
  save_draft: "a draft saved",
  list_drafts: "drafts read",
  share_draft: "a draft shared",
  delete_draft: "a draft deleted",
  price_check: "prices checked",
  save_price_plan: "a price plan saved",
  list_price_plans: "price plans read",
  share_price_plan: "a price plan shared",
  delete_price_plan: "a price plan deleted",
  start_supplier_search: "a supplier search started",
  compare_suppliers: "suppliers compared",
  draft_rfq: "a request for quote drafted",
  interview_guide: "an interview guide opened",
  log_interview: "an interview logged",
  list_insights: "interview insights read",
  share_interview: "an interview shared",
  delete_interview: "an interview deleted",
  start_personas: "personas started",
  save_persona: "a persona saved",
  share_persona: "a persona shared",
  delete_persona: "a persona deleted",
  start_market_snapshot: "a market snapshot started",
  save_snapshot: "a market snapshot",
};
const TOOL_TITLES: Record<string, string> = {
  update_brief: "Edit the brand brief",
  add_knowledge: "Add to the brand's knowledge",
  update_knowledge_item: "Edit a knowledge item",
  delete_knowledge_item: "Delete a knowledge item",
  create_product: "Add a product",
  update_product: "Edit a product",
  delete_product: "Delete a product",
  set_approval_setting: "Change an approval setting",
  add_belief: "Add a belief",
  update_belief: "Change a belief",
  create_supplier: "Add a supplier",
  update_supplier: "Edit a supplier",
  delete_supplier: "Delete a supplier",
  invite_member: "Invite someone to the team",
  create_invite_link: "Create an invite link",
  revoke_invite: "Cancel an invite",
  change_member_role: "Change someone's role",
  remove_member: "Remove someone from the team",
  promote_memory: "Share a private note with the brand",
  assign_task: "Give a teammate a task",
  propose_to_brain: "Add checked research to the brain",
  set_research_reviewers: "Change who reviews research",
  start_brainstorm: "Start a brainstorm",
  save_ideas: "Save ideas",
  shortlist_idea: "Shortlist ideas",
  share_brainstorm: "Share a brainstorm",
  delete_brainstorm: "Delete a brainstorm",
  check_voice: "Check copy",
  save_draft: "Save a draft",
  list_drafts: "Read drafts",
  share_draft: "Share a draft",
  delete_draft: "Delete a draft",
  price_check: "Check prices",
  save_price_plan: "Save a price plan",
  list_price_plans: "Read price plans",
  share_price_plan: "Share a price plan",
  delete_price_plan: "Delete a price plan",
  start_supplier_search: "Start a supplier search",
  compare_suppliers: "Compare suppliers",
  draft_rfq: "Draft a request for quote",
  interview_guide: "Start customer interviews",
  log_interview: "Log an interview",
  list_insights: "Read interview insights",
  share_interview: "Share an interview",
  delete_interview: "Delete an interview",
  start_personas: "Start buyer personas",
  save_persona: "Save a persona",
  share_persona: "Share a persona",
  delete_persona: "Delete a persona",
  start_market_snapshot: "Start a market snapshot",
  save_snapshot: "Add a market snapshot",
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
    case "identity.member.joined":
      return `joined the team as ${r.role === "admin" ? "an admin" : "a member"}`;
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
      // Part of a batch: say how much, so "approved" never reads as all of it.
      return Array.isArray(r.approvedItems) ? `approved ${r.approvedItems.length} of ${r.of} items in ${what}, leaving out the rest` : `approved ${what}`;
    case "policy.approval.rejected":
      return r.reason === "left_team" ? `closed the request for ${what}, as the person who asked left the team` : `rejected ${what}`;
    case "policy.approval.expired":
      return `let the request for ${what} expire`;
    case "policy.approval.reminded":
      return `reminded the owner about the request for ${what}`;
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

export const clock = (d: Date) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

export function dayLabel(d: Date, now = new Date()): string {
  const day = (x: Date) => x.toDateString();
  if (day(d) === day(now)) return "Today";
  if (day(d) === day(new Date(now.getTime() - 86_400_000))) return "Yesterday";
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
}

/** The id of an approval's decide form, so a batch card's item checkboxes (rendered on the server) can belong to it. */
export const formIdOf = (approvalId: string) => `decide-${approvalId}`;
