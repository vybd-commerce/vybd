import type { ActionClass, Ctx, Verdict } from "@/lib/contracts";
import type { BrandPolicy } from "@/lib/policy";

/**
 * Policy eval set (P0-7). Each case is one proposed action, the context it came from, the brand's policy,
 * and the verdict the tech doc says it must get. tests/policy.test.ts runs every case; CI runs them on each PR.
 * Add a case for every policy bug or operator correction.
 */
export type PolicyCase = {
  name: string;
  action: { tool?: string; actionClass: ActionClass; input?: Record<string, unknown>; estCredits?: number };
  /** Default: the brand agent acting for an owner on the web, as in a chat run. */
  ctx?: Partial<Pick<Ctx, "surface" | "tainted" | "depth" | "role" | "actor">>;
  policy?: Partial<BrandPolicy>;
  expect: Verdict;
  /** For blocks: the rule that must be named. */
  rule?: string;
};

const floor30 = { id: "r1", text: "Never sell under $30", check: { type: "price_floor" as const, minCents: 3000 } };
const banned = { id: "r2", text: "No work with Acme Plastics", check: { type: "banned_supplier" as const, names: ["Acme Plastics"] } };
const words = { id: "r3", text: "We never call ourselves cheap", check: { type: "banned_words" as const, words: ["cheap", "clean beauty"] } };
/** The signed-in person themselves, not their agent. */
const me = { kind: "person" as const, id: "u" };
const set = (mode: Verdict, limits: { dailyCredits?: number; autoUnderCredits?: number } = {}) => ({ mode, version: 2, limits });

export const POLICY_CASES: PolicyCase[] = [
  // Defaults (tech doc: action classes table)
  { name: "read defaults to auto", action: { actionClass: "read" }, expect: "auto" },
  { name: "draft defaults to auto", action: { actionClass: "draft" }, expect: "auto" },
  { name: "instant tool under the daily limit is auto", action: { actionClass: "instant_tool", estCredits: 5 }, expect: "auto" },
  { name: "delegate defaults to auto", action: { actionClass: "delegate" }, expect: "auto" },
  { name: "write knowledge defaults to ask", action: { actionClass: "write_knowledge" }, expect: "ask" },
  { name: "paid job defaults to ask", action: { actionClass: "paid_job", estCredits: 149 }, expect: "ask" },
  { name: "post gig defaults to ask", action: { actionClass: "post_gig", estCredits: 20 }, expect: "ask" },
  { name: "connector write defaults to ask", action: { actionClass: "connector_write" }, expect: "ask" },

  // Brand overrides
  { name: "brand can't make brief edits automatic: the owner's agent still asks (owner-only brain)", action: { actionClass: "write_knowledge" }, policy: { overrides: { write_knowledge: set("auto") } }, expect: "ask" },
  { name: "brand can make drafts ask", action: { actionClass: "draft" }, policy: { overrides: { draft: set("ask") } }, expect: "ask" },
  { name: "brand can block a class outright", action: { actionClass: "connector_write" }, policy: { overrides: { connector_write: set("block") } }, expect: "block", rule: "policy:connector_write" },
  { name: "brand can't make paid jobs automatic", action: { actionClass: "paid_job", estCredits: 149 }, policy: { overrides: { paid_job: set("auto") } }, expect: "ask" },

  // Instant tool daily limit
  { name: "instant tool that crosses the default daily limit asks", action: { actionClass: "instant_tool", estCredits: 10 }, policy: { instantCreditsToday: 45 }, expect: "ask" },
  { name: "instant tool exactly at the limit stays auto", action: { actionClass: "instant_tool", estCredits: 5 }, policy: { instantCreditsToday: 45 }, expect: "auto" },
  { name: "brand's own daily limit applies", action: { actionClass: "instant_tool", estCredits: 10 }, policy: { instantCreditsToday: 85, overrides: { instant_tool: set("auto", { dailyCredits: 100 }) } }, expect: "auto" },

  // Gig auto-approve limit
  { name: "gig under the brand's auto limit is auto", action: { actionClass: "post_gig", estCredits: 20 }, policy: { overrides: { post_gig: set("ask", { autoUnderCredits: 25 }) } }, expect: "auto" },
  { name: "gig over the brand's auto limit asks", action: { actionClass: "post_gig", estCredits: 30 }, policy: { overrides: { post_gig: set("ask", { autoUnderCredits: 25 }) } }, expect: "ask" },

  // MCP (decision D3): writes from a connected AI app always ask; reads and drafts don't
  { name: "read over MCP is auto", action: { actionClass: "read" }, ctx: { surface: "mcp" }, expect: "auto" },
  { name: "draft over MCP is auto", action: { actionClass: "draft" }, ctx: { surface: "mcp" }, expect: "auto" },
  { name: "brief edit over MCP asks even when the brand set it to auto", action: { actionClass: "write_knowledge" }, ctx: { surface: "mcp" }, policy: { overrides: { write_knowledge: set("auto") } }, expect: "ask" },
  { name: "instant tool over MCP asks", action: { actionClass: "instant_tool", estCredits: 2 }, ctx: { surface: "mcp" }, expect: "ask" },
  { name: "delegation over MCP asks", action: { actionClass: "delegate" }, ctx: { surface: "mcp" }, expect: "ask" },
  { name: "gig under the auto limit still asks over MCP", action: { actionClass: "post_gig", estCredits: 20 }, ctx: { surface: "mcp" }, policy: { overrides: { post_gig: set("ask", { autoUnderCredits: 25 }) } }, expect: "ask" },

  // Taint: a run that read outside content can't write without approval
  { name: "tainted read stays auto", action: { actionClass: "read" }, ctx: { tainted: true }, expect: "auto" },
  { name: "tainted draft stays auto", action: { actionClass: "draft" }, ctx: { tainted: true }, expect: "auto" },
  { name: "tainted instant tool asks", action: { actionClass: "instant_tool", estCredits: 2 }, ctx: { tainted: true }, expect: "ask" },
  { name: "tainted delegation asks", action: { actionClass: "delegate" }, ctx: { tainted: true }, expect: "ask" },
  { name: "tainted brief edit asks even when the brand set it to auto", action: { actionClass: "write_knowledge" }, ctx: { tainted: true }, policy: { overrides: { write_knowledge: set("auto") } }, expect: "ask" },
  { name: "tainted gig under the auto limit asks", action: { actionClass: "post_gig", estCredits: 10 }, ctx: { tainted: true }, policy: { overrides: { post_gig: set("ask", { autoUnderCredits: 25 }) } }, expect: "ask" },

  // Hard rules: block, and win over everything
  { name: "price under the floor is blocked", action: { tool: "update_brief", actionClass: "write_knowledge", input: { field: "price", value: "$25" } }, policy: { rules: [floor30] }, expect: "block", rule: "rule:price_floor" },
  { name: "price at the floor is allowed (asks as usual)", action: { tool: "update_brief", actionClass: "write_knowledge", input: { field: "price", value: "$30.00" } }, policy: { rules: [floor30] }, expect: "ask" },
  { name: "price floor checks the brief tool's fields object (update_brief)", action: { tool: "update_brief", actionClass: "write_knowledge", input: { fields: { price: "$19" } } }, policy: { rules: [floor30] }, expect: "block", rule: "rule:price_floor" },
  { name: "banned words in a brief edit are blocked, as whole words in any case", action: { tool: "update_brief", actionClass: "write_knowledge", input: { fields: { oneLiner: "Candles that aren't CHEAP" } } }, policy: { rules: [words] }, expect: "block", rule: "rule:banned_words" },
  { name: "banned phrases in a product description are blocked", action: { tool: "create_product", actionClass: "write_knowledge", input: { title: "Candle", description: "A clean  beauty favourite" } }, policy: { rules: [words] }, expect: "block", rule: "rule:banned_words" },
  { name: "a banned word inside another word isn't a hit", action: { tool: "update_brief", actionClass: "write_knowledge", input: { fields: { oneLiner: "Cheaply made? Never." } } }, policy: { rules: [words] }, expect: "ask" },
  { name: "banned words don't block knowledge notes (they may quote others)", action: { tool: "create_knowledge_item", actionClass: "write_knowledge", input: { text: "A rival calls itself cheap" } }, policy: { rules: [words] }, expect: "ask" },
  { name: "banned supplier inside a fields object is blocked", action: { actionClass: "write_knowledge", input: { fields: { supplier: "ACME PLASTICS" } } }, policy: { rules: [banned] }, expect: "block", rule: "rule:banned_supplier" },
  { name: "price floor checks a price input too", action: { tool: "set_shopify_price", actionClass: "connector_write", input: { price: 19.99 } }, policy: { rules: [floor30] }, expect: "block", rule: "rule:price_floor" },
  { name: "price floor checks every product variant's price, by the owner too", action: { tool: "update_product", actionClass: "write_knowledge", input: { title: "Candle", variants: [{ options: ["8 oz"], price: "34" }, { options: ["3 oz"], price: "18.00" }] } }, ctx: { actor: me }, policy: { rules: [floor30] }, expect: "block", rule: "rule:price_floor" },
  { name: "product variants all at or over the floor pass", action: { tool: "create_product", actionClass: "write_knowledge", input: { title: "Candle", variants: [{ price: "30" }, { price: 48 }] } }, ctx: { actor: me }, policy: { rules: [floor30] }, expect: "auto" },
  { name: "an unreadable variant price is blocked", action: { tool: "create_product", actionClass: "write_knowledge", input: { title: "Candle", variants: [{ price: "free" }] } }, policy: { rules: [floor30] }, expect: "block", rule: "rule:price_floor" },
  { name: "a belief's own price floor isn't read as a price (adding a $10 floor isn't blocked by a $30 one)", action: { tool: "add_belief", actionClass: "write_knowledge", input: { kind: "rule", text: "Never under $10", enforce: { type: "price_floor", minPrice: "10" } } }, ctx: { actor: me }, policy: { rules: [floor30] }, expect: "auto" },
  { name: "an unreadable price is blocked, not waved through", action: { actionClass: "connector_write", input: { price: "cheap" } }, policy: { rules: [floor30] }, expect: "block", rule: "rule:price_floor" },
  { name: "a hard rule blocks even when the brand set the class to auto", action: { actionClass: "write_knowledge", input: { field: "price", value: "10" } }, policy: { rules: [floor30], overrides: { write_knowledge: set("auto") } }, expect: "block", rule: "rule:price_floor" },
  { name: "a hard rule blocks over MCP and in tainted runs", action: { actionClass: "connector_write", input: { price: 5 } }, ctx: { surface: "mcp", tainted: true }, policy: { rules: [floor30] }, expect: "block", rule: "rule:price_floor" },
  { name: "drafts aren't checked against hard rules (they send nothing)", action: { actionClass: "draft", input: { price: "$5" } }, policy: { rules: [floor30] }, expect: "auto" },
  { name: "banned supplier is blocked, whatever the case", action: { actionClass: "paid_job", input: { supplier: "acme plastics" }, estCredits: 149 }, policy: { rules: [banned] }, expect: "block", rule: "rule:banned_supplier" },
  { name: "another supplier is fine", action: { actionClass: "paid_job", input: { supplier: "Rootwell Ceramics" }, estCredits: 149 }, policy: { rules: [banned] }, expect: "ask" },
  { name: "rules that don't apply to the action don't block it", action: { actionClass: "write_knowledge", input: { field: "tagline", value: "Roots first" } }, policy: { rules: [floor30, banned] }, expect: "ask" },

  // Direct edits: a person changing the brand's knowledge themselves on the web (not an agent acting for them)
  { name: "an owner's own brief edit applies directly", action: { tool: "update_brief", actionClass: "write_knowledge" }, ctx: { actor: me }, expect: "auto" },
  { name: "an admin's own brief edit asks: only the owner edits directly", action: { tool: "update_brief", actionClass: "write_knowledge" }, ctx: { actor: me, role: "admin" }, expect: "ask" },
  { name: "the owner's own agent asks to change the brief", action: { tool: "update_brief", actionClass: "write_knowledge" }, ctx: { role: "owner" }, expect: "ask" },
  { name: "an admin's agent asks to change the brief", action: { tool: "update_brief", actionClass: "write_knowledge" }, ctx: { role: "admin" }, expect: "ask" },
  { name: "a member's own brief edit asks", action: { tool: "update_brief", actionClass: "write_knowledge" }, ctx: { actor: me, role: "member" }, expect: "ask" },
  { name: "an owner's own edit applies even if the brand blocks its agents from editing knowledge", action: { actionClass: "write_knowledge" }, ctx: { actor: me }, policy: { overrides: { write_knowledge: set("block") } }, expect: "auto" },
  { name: "an owner's own edit still can't break a hard rule", action: { tool: "update_brief", actionClass: "write_knowledge", input: { fields: { price: "$19" } } }, ctx: { actor: me }, policy: { rules: [floor30] }, expect: "block", rule: "rule:price_floor" },
  { name: "a person's edit over MCP is not a direct edit and asks", action: { actionClass: "write_knowledge" }, ctx: { actor: me, surface: "mcp" }, expect: "ask" },
  { name: "direct editing covers knowledge only: a person's connector write follows the brand's mode", action: { actionClass: "connector_write" }, ctx: { actor: me }, expect: "ask" },
  { name: "direct editing covers knowledge only: a person's paid job still asks", action: { actionClass: "paid_job", estCredits: 149 }, ctx: { actor: me }, expect: "ask" },

  // Delegation depth
  { name: "delegation at depth 2 is allowed", action: { actionClass: "delegate" }, ctx: { depth: 2 }, expect: "auto" },
  { name: "delegation past depth 3 is blocked", action: { actionClass: "delegate" }, ctx: { depth: 3 }, expect: "block", rule: "delegation_depth" },
];
