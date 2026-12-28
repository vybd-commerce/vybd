/**
 * OAuth scopes for agents connected over MCP (ported from vybd-agent, legacy handling removed).
 * Every tool declares the one scope it needs; the web app runs as the signed-in user and isn't limited by scopes.
 * Add a scope only once a tool declares it. Writes over MCP still go to approval whatever the scope (decision D3).
 */
export const SCOPES = {
  "brand:read": "See your brands, briefs and activity, and your own notes and tasks",
  "brand:write": "Propose changes to your brands (the owner approves each one), and keep your own notes and tasks",
  "brand:approve": "Show Approve and Reject buttons in the chat for brands you own. Only you can press them",
  work: "Do paid work for brands on Vybd Work, as a contributor",
} as const;

export type Scope = keyof typeof SCOPES;

export const ALL_SCOPES = Object.keys(SCOPES) as Scope[];

/** What a new request gets when it asks for nothing we know: least privilege. */
export const DEFAULT_SCOPES: Scope[] = ["brand:read"];

const isScope = (s: string): s is Scope => Object.hasOwn(SCOPES, s);

/** Known scopes in the string, in a stable order. Unknown ones (`openid`, `offline_access`, typos) are dropped. */
function known(raw: string | null | undefined): Scope[] {
  const granted = new Set((raw ?? "").split(/\s+/).filter(isScope));
  return ALL_SCOPES.filter((s) => granted.has(s));
}

/** Scopes for a new authorization request. Nothing recognised gets brand:read only. */
export function parseRequestedScopes(raw: string | null | undefined): Scope[] {
  const scopes = known(raw);
  return scopes.length ? scopes : [...DEFAULT_SCOPES];
}

/** Scopes stored on a code or token row. Fails closed: an empty or unknown scope grants nothing. */
export function parseStoredScopes(raw: string | null | undefined): Scope[] {
  return known(raw);
}

/** A refresh may ask for fewer scopes than were granted (RFC 6749 §6), never more or unknown ones. */
export function narrowScopes(requested: string, granted: readonly Scope[]): Scope[] | null {
  const parts = requested.split(/\s+/).filter(Boolean);
  if (!parts.length || parts.some((p) => !isScope(p))) return null;
  const scopes = known(requested);
  if (scopes.some((s) => !granted.includes(s))) return null;
  return scopes;
}

/** What the founder ticked on the consent screen, limited to what the client asked for. */
export function consentedScopes(requested: readonly Scope[], ticked: readonly string[]): Scope[] {
  return requested.filter((s) => ticked.includes(s));
}

export const formatScopes = (scopes: readonly Scope[]) => scopes.join(" ");
