import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, asc, eq, gt, isNotNull, isNull, or, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import { ALL_SCOPES, DEFAULT_SCOPES, formatScopes, narrowScopes, parseRequestedScopes, parseStoredScopes, type Scope } from "./scopes";
import { appUrl } from "@/lib/core";

// Minimal OAuth 2.1 authorization server for MCP clients: dynamic client registration,
// authorization code + PKCE (S256), refresh token rotation. Tokens are stored hashed.

export const ACCESS_TTL_S = 60 * 60;
const REFRESH_TTL_S = 60 * 60 * 24 * 30;
const CODE_TTL_S = 5 * 60;

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const token = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`;

export function mcpResourceUrl() {
  return `${appUrl()}/api/mcp`;
}

export function authServerMetadata() {
  const base = appUrl();
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: ALL_SCOPES,
  };
}

export function protectedResourceMetadata() {
  return {
    resource: mcpResourceUrl(),
    authorization_servers: [appUrl()],
    scopes_supported: ALL_SCOPES,
    bearer_methods_supported: ["header"],
    resource_name: "Vybd",
  };
}

/** PKCE S256: base64url(sha256(verifier)) must equal the challenge. */
export function verifyPkce(verifier: string, challenge: string) {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const computed = createHash("sha256").update(verifier).digest("base64url");
  const a = Buffer.from(computed);
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function validRedirectUri(uri: string) {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    // https anywhere; http only for loopback (local MCP clients such as the inspector).
    return u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.includes(u.hostname));
  } catch {
    return false;
  }
}

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

/**
 * Exact match, except loopback redirects may use any port (RFC 8252 §7.3): CLI clients such as
 * Claude Code and Codex bind a free port for each login.
 */
export function redirectUriAllowed(registered: string[], uri: string) {
  if (registered.includes(uri)) return true;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" || !LOOPBACK.includes(u.hostname)) return false;
  return registered.some((r) => {
    try {
      const v = new URL(r);
      return v.protocol === "http:" && v.hostname === u.hostname && v.pathname === u.pathname && v.search === u.search;
    } catch {
      return false;
    }
  });
}

/** Where Claude and ChatGPT receive sign-in codes (claude.com/docs connectors/building/authentication; developers.openai.com/apps-sdk/build/auth). */
const CARD_APPS = [
  /^https:\/\/claude\.(ai|com)\/api\/mcp\/auth_callback$/,
  /^https:\/\/chatgpt\.com\/connector_platform_oauth_redirect$/,
  /^https:\/\/chatgpt\.com\/connector\/oauth\/[\w-]+$/,
];

/**
 * Is this app Claude or ChatGPT? Judged by where its sign-in codes go, since anyone can register any name: an app
 * that isn't one of them never receives a code sent there. Only these keep a card's buttons apart from the model.
 */
export const showsCardButtons = (redirectUris: readonly string[]) => redirectUris.length > 0 && redirectUris.every((u) => CARD_APPS.some((re) => re.test(u)));

/** The permissions the consent screen offers this app. brand:approve is only for apps that show our cards. */
export function offeredScopes(client: { redirectUris: string[] }, requested: string | null | undefined): Scope[] {
  const scopes = parseRequestedScopes(requested).filter((s) => s !== "brand:approve" || showsCardButtons(client.redirectUris));
  return scopes.length ? scopes : [...DEFAULT_SCOPES];
}

export async function registerClient(input: { redirect_uris?: unknown; client_name?: unknown; token_endpoint_auth_method?: unknown }) {
  const uris = Array.isArray(input.redirect_uris) ? input.redirect_uris.filter((u): u is string => typeof u === "string") : [];
  if (!uris.length || !uris.every(validRedirectUri)) {
    return { error: "invalid_redirect_uri", error_description: "redirect_uris must be https (or http on localhost)" } as const;
  }
  const method = input.token_endpoint_auth_method === undefined ? "none" : String(input.token_endpoint_auth_method);
  if (!["none", "client_secret_post", "client_secret_basic"].includes(method)) {
    return { error: "invalid_client_metadata", error_description: "unsupported token_endpoint_auth_method" } as const;
  }
  const id = `vybd_${randomBytes(12).toString("hex")}`;
  const secret = method === "none" ? null : token("vcs");
  const name = typeof input.client_name === "string" ? input.client_name.slice(0, 100) : null;
  await db.insert(schema.oauthClients).values({ id, name, redirectUris: uris, secretHash: secret ? sha256(secret) : null });
  return {
    client_id: id,
    ...(secret && { client_secret: secret, client_secret_expires_at: 0 }),
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name ?? undefined,
    redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: method,
  };
}

export async function getClient(clientId: string) {
  return db.query.oauthClients.findFirst({ where: eq(schema.oauthClients.id, clientId) });
}

async function lockConnection(tx: Tx, userId: string, clientId: string) {
  // Serialize credential issuance and revocation for this account and client, even when no token exists yet.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${userId}), hashtext(${clientId}))`);
}

export async function listConnectedAgents(userId: string) {
  const tokens = schema.oauthTokens;
  const now = new Date();
  const rows = await db
    .select({
      clientId: tokens.clientId,
      name: schema.oauthClients.name,
      scope: tokens.scope,
      connectedAt: tokens.connectedAt,
      lastUsedAt: tokens.lastUsedAt,
    })
    .from(tokens)
    .innerJoin(schema.oauthClients, eq(tokens.clientId, schema.oauthClients.id))
    .where(and(
      eq(tokens.userId, userId),
      isNull(tokens.revokedAt),
      or(
        gt(tokens.expiresAt, now),
        and(isNotNull(tokens.refreshTokenHash), gt(tokens.createdAt, new Date(now.getTime() - REFRESH_TTL_S * 1000))),
      ),
    ))
    .orderBy(asc(tokens.connectedAt), asc(tokens.clientId));

  const agents = new Map<string, {
    clientId: string;
    name: string;
    scopes: Set<Scope>;
    connectedAt: Date;
    lastUsedAt: Date | null;
  }>();
  for (const { clientId, name, scope, connectedAt, lastUsedAt } of rows) {
    const agent = agents.get(clientId) ?? {
      clientId,
      name: name?.trim() || "Unnamed agent",
      scopes: new Set<Scope>(),
      connectedAt,
      lastUsedAt: null,
    };
    for (const permission of parseStoredScopes(scope)) agent.scopes.add(permission);
    if (lastUsedAt && (!agent.lastUsedAt || lastUsedAt > agent.lastUsedAt)) agent.lastUsedAt = lastUsedAt;
    agents.set(clientId, agent);
  }
  return Array.from(agents.values(), (agent) => ({
    ...agent,
    scopes: ALL_SCOPES.filter((scope) => agent.scopes.has(scope)),
  }));
}

export async function revokeConnectedAgent(userId: string, clientId: string) {
  await db.transaction(async (tx) => {
    await lockConnection(tx, userId, clientId);
    const { oauthTokens, oauthCodes } = schema;
    await tx.delete(oauthTokens).where(and(eq(oauthTokens.userId, userId), eq(oauthTokens.clientId, clientId)));
    // A code from earlier consent could otherwise reconnect the agent after revoke.
    await tx.delete(oauthCodes).where(and(eq(oauthCodes.userId, userId), eq(oauthCodes.clientId, clientId)));
  });
}

export async function createAuthCode(input: {
  clientId: string;
  userId: string;
  redirectUri: string;
  codeChallenge: string;
  scope?: string | null;
  resource?: string | null;
}) {
  const code = token("vac");
  await db.transaction(async (tx) => {
    await lockConnection(tx, input.userId, input.clientId);
    await tx.insert(schema.oauthCodes).values({
      code: sha256(code),
      clientId: input.clientId,
      userId: input.userId,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      scope: input.scope ?? null,
      resource: input.resource ?? null,
      expiresAt: new Date(Date.now() + CODE_TTL_S * 1000),
    });
  });
  return code;
}

async function issueTokens(
  tx: Tx,
  clientId: string,
  userId: string,
  storedScope: string | null,
  usage?: { connectedAt: Date; lastUsedAt: Date | null },
) {
  const scopes = parseStoredScopes(storedScope);
  // Never issue an empty grant.
  if (!scopes.length) return { error: "invalid_scope", error_description: "No known permissions were granted" } as const;
  const scope = formatScopes(scopes);
  const access = token("vat");
  const refresh = token("vrt");
  await tx.insert(schema.oauthTokens).values({
    accessTokenHash: sha256(access),
    refreshTokenHash: sha256(refresh),
    clientId,
    userId,
    scope,
    connectedAt: usage?.connectedAt,
    lastUsedAt: usage?.lastUsedAt,
    expiresAt: new Date(Date.now() + ACCESS_TTL_S * 1000),
  });
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope };
}

type TokenError = { error: string; error_description?: string };

export function checkClientSecret(client: { secretHash: string | null }, secret: string | null): boolean {
  if (!client.secretHash) return true;
  if (!secret) return false;
  const a = Buffer.from(sha256(secret));
  const b = Buffer.from(client.secretHash);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function exchangeToken(params: URLSearchParams, basicAuth: { id: string; secret: string } | null): Promise<TokenError | Awaited<ReturnType<typeof issueTokens>>> {
  const clientId = basicAuth?.id ?? params.get("client_id");
  if (!clientId) return { error: "invalid_client" };
  const client = await getClient(clientId);
  if (!client || !checkClientSecret(client, basicAuth?.secret ?? params.get("client_secret"))) return { error: "invalid_client" };

  const grant = params.get("grant_type");
  if (grant === "authorization_code") {
    const code = params.get("code");
    const verifier = params.get("code_verifier");
    if (!code || !verifier) return { error: "invalid_request" };
    const codes = schema.oauthCodes;
    const match = and(eq(codes.code, sha256(code)), eq(codes.clientId, clientId));
    const pending = await db.query.oauthCodes.findFirst({ where: match, columns: { userId: true } });
    if (!pending) return { error: "invalid_grant" };
    return db.transaction(async (tx) => {
      await lockConnection(tx, pending.userId, clientId);
      // Single use. Re-read under the lock in case revocation or another exchange consumed the code.
      const [row] = await tx.delete(codes).where(match).returning();
      if (!row || row.expiresAt <= new Date()) return { error: "invalid_grant" };
      if (params.get("redirect_uri") && params.get("redirect_uri") !== row.redirectUri) return { error: "invalid_grant" };
      if (!verifyPkce(verifier, row.codeChallenge)) return { error: "invalid_grant", error_description: "PKCE check failed" };
      return issueTokens(tx, clientId, row.userId, row.scope);
    });
  }

  if (grant === "refresh_token") {
    const refresh = params.get("refresh_token");
    if (!refresh) return { error: "invalid_request" };
    // Validate everything before rotating, so a wrong client, an expired token or a bad scope request
    // never burns the legitimate client's refresh token.
    const current = await db.query.oauthTokens.findFirst({
      where: and(eq(schema.oauthTokens.refreshTokenHash, sha256(refresh)), isNull(schema.oauthTokens.revokedAt)),
    });
    if (!current || current.clientId !== clientId || current.createdAt.getTime() + REFRESH_TTL_S * 1000 <= Date.now()) {
      return { error: "invalid_grant" };
    }
    // A refresh may narrow the grant (RFC 6749 §6) but never widen it. An omitted or blank scope keeps the grant.
    const requested = params.get("scope")?.trim();
    let scope = current.scope;
    if (requested) {
      const narrowed = narrowScopes(requested, parseStoredScopes(current.scope));
      if (!narrowed) return { error: "invalid_scope", error_description: "A refresh can only ask for scopes already granted" };
      scope = formatScopes(narrowed);
    }
    if (!parseStoredScopes(scope).length) return { error: "invalid_scope", error_description: "No known permissions were granted" };
    return db.transaction(async (tx) => {
      await lockConnection(tx, current.userId, clientId);
      const tokens = schema.oauthTokens;
      // Rotation and replacement commit together. Revoke or another refresh may have removed this grant.
      const [row] = await tx
        .update(tokens)
        .set({ revokedAt: new Date(), refreshTokenHash: null })
        .where(and(
          eq(tokens.id, current.id),
          isNull(tokens.revokedAt),
          gt(tokens.createdAt, new Date(Date.now() - REFRESH_TTL_S * 1000)),
        ))
        .returning({ connectedAt: tokens.connectedAt, lastUsedAt: tokens.lastUsedAt });
      if (!row) return { error: "invalid_grant" };
      return issueTokens(tx, clientId, current.userId, scope, row);
    });
  }

  return { error: "unsupported_grant_type" };
}

/** Bearer token → user id, client and granted scopes, or null if missing, unknown, expired or revoked. */
export async function verifyAccessToken(bearer: string | null) {
  const m = bearer?.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const tokens = schema.oauthTokens;
  const utcNow = sql`clock_timestamp() at time zone 'UTC'`;
  const active = and(
    eq(tokens.accessTokenHash, sha256(m[1].trim())),
    isNull(tokens.revokedAt),
    gt(tokens.expiresAt, utcNow),
  );
  const needsUsageUpdate = sql<boolean>`(${tokens.lastUsedAt} is null or ${tokens.lastUsedAt} <= ${utcNow} - interval '1 minute')`;
  const identity = { userId: tokens.userId, clientId: tokens.clientId, scope: tokens.scope };

  const [current] = await db.select({ ...identity, needsUsageUpdate }).from(tokens).where(active);
  if (!current) return null;

  let row: Pick<typeof tokens.$inferSelect, "userId" | "clientId" | "scope"> = current;
  if (current.needsUsageUpdate) {
    const [updated] = await db.update(tokens)
      .set({ lastUsedAt: utcNow })
      .where(and(active, needsUsageUpdate))
      .returning(identity);
    // Another request may have recorded usage, or the token may have been revoked or expired.
    const stillActive = updated ?? (await db.select(identity).from(tokens).where(active))[0];
    if (!stillActive) return null;
    row = stillActive;
  }
  return { userId: row.userId, clientId: row.clientId, scopes: parseStoredScopes(row.scope) };
}

/**
 * RFC 7662 for vybd-work: whether an access token is live, whose it is and its scopes. Email and name only for
 * tokens with the work scope (contributors signing in to Vybd Work).
 */
export async function introspectToken(raw: string) {
  const tokens = schema.oauthTokens;
  const [row] = await db
    .select({ userId: tokens.userId, scope: tokens.scope, expiresAt: tokens.expiresAt, email: schema.users.email, name: schema.users.name })
    .from(tokens)
    .innerJoin(schema.users, eq(schema.users.id, tokens.userId))
    .where(and(eq(tokens.accessTokenHash, sha256(raw.trim())), isNull(tokens.revokedAt), gt(tokens.expiresAt, sql`clock_timestamp() at time zone 'UTC'`)));
  if (!row) return { active: false as const };
  const scopes = parseStoredScopes(row.scope);
  const exp = Math.floor(row.expiresAt.getTime() / 1000);
  const base = { active: true as const, sub: row.userId, scope: scopes.join(" "), exp };
  return scopes.includes("work") ? { ...base, email: row.email ?? undefined, name: row.name ?? undefined } : base;
}

/**
 * Sweep expired OAuth rows and old rate-limit windows. Safe to run any time.
 * Not scheduled yet: nothing calls it (see HANDOFF.md). Wire it into the worker's sweep.
 * @public
 */
export async function cleanupExpired() {
  await db.execute(sql`delete from oauth_codes where expires_at < now()`);
  // Refresh tokens live 30 days from issue; rotated (revoked) rows are dead at once.
  await db.execute(sql`delete from oauth_tokens where created_at < now() - interval '31 days' or revoked_at < now() - interval '1 day'`);
  await db.execute(sql`delete from oauth_clients c where c.created_at < now() - interval '7 days'
    and not exists (select 1 from oauth_tokens t where t.client_id = c.id)
    and not exists (select 1 from oauth_codes o where o.client_id = c.id)`);
  await db.execute(sql`delete from rate_limits where window_start < now() - interval '1 day'`);
}
