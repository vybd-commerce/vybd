import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import { createAuthCode, exchangeToken, registerClient, sha256, verifyAccessToken } from "@/lib/identity/oauth";

let userId: string;
let clientId: string;
const redirectUri = "http://localhost:5555/callback";

beforeAll(async () => {
  const [u] = await db.insert(schema.users).values({ email: `oauth-${Date.now()}@test.dev` }).returning();
  userId = u.id;
  const client = await registerClient({ redirect_uris: [redirectUri], client_name: "Flow test" });
  if ("error" in client) throw new Error(client.error);
  clientId = client.client_id;
});

afterAll(async () => {
  await sql.end();
});

function pkce() {
  const verifier = randomBytes(40).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

const exchange = (params: Record<string, string>) => exchangeToken(new URLSearchParams(params), null);

async function tokensFor(scope: string | null) {
  const { verifier, challenge } = pkce();
  const code = await createAuthCode({ clientId, userId, redirectUri, codeChallenge: challenge, scope });
  const res = await exchange({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: redirectUri });
  if ("error" in res) throw new Error(res.error);
  return res;
}

const refreshWith = (refresh_token: string, extra: Record<string, string> = {}) =>
  exchange({ grant_type: "refresh_token", client_id: clientId, refresh_token, ...extra });

describe("client registration", () => {
  it("rejects bad redirect URIs and auth methods", async () => {
    expect(await registerClient({ redirect_uris: ["http://evil.example/cb"] })).toMatchObject({ error: "invalid_redirect_uri" });
    expect(await registerClient({ redirect_uris: [] })).toMatchObject({ error: "invalid_redirect_uri" });
    expect(await registerClient({ redirect_uris: [redirectUri], token_endpoint_auth_method: "private_key_jwt" })).toMatchObject({
      error: "invalid_client_metadata",
    });
  });
});

describe("authorization code", () => {
  it("issues tokens for exactly the consented scopes", async () => {
    const res = await tokensFor("brand:read");
    expect(res.scope).toBe("brand:read");
    expect(await verifyAccessToken(`Bearer ${res.access_token}`)).toEqual({ userId, clientId, scopes: ["brand:read"] });
  });

  it("is single use and checks PKCE", async () => {
    const { verifier, challenge } = pkce();
    const code = await createAuthCode({ clientId, userId, redirectUri, codeChallenge: challenge, scope: "brand:read" });
    const wrong = await exchange({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: pkce().verifier });
    expect("error" in wrong && wrong.error).toBe("invalid_grant");
    // The failed attempt consumed the code.
    const again = await exchange({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier });
    expect("error" in again && again.error).toBe("invalid_grant");
  });

  it("issues nothing for a code with no known scope", async () => {
    const { verifier, challenge } = pkce();
    for (const scope of [null, "vybd"]) {
      const code = await createAuthCode({ clientId, userId, redirectUri, codeChallenge: challenge, scope });
      const res = await exchange({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier });
      expect("error" in res && res.error).toBe("invalid_scope");
    }
  });
});

describe("refresh", () => {
  it("keeps the grant, or narrows it, and never widens it without burning the token", async () => {
    const res = await tokensFor("brand:read");
    const widen = await refreshWith(res.refresh_token, { scope: "brand:write" });
    expect("error" in widen && widen.error).toBe("invalid_scope");
    const kept = await refreshWith(res.refresh_token, { scope: " " });
    if ("error" in kept) throw new Error(kept.error);
    expect(kept.scope).toBe("brand:read");

    const both = await tokensFor("brand:read brand:write");
    const narrowed = await refreshWith(both.refresh_token, { scope: "brand:read" });
    if ("error" in narrowed) throw new Error(narrowed.error);
    expect((await verifyAccessToken(`Bearer ${narrowed.access_token}`))?.scopes).toEqual(["brand:read"]);
  });

  it("rejects an expired refresh token", async () => {
    const refresh = `vrt_${randomBytes(32).toString("base64url")}`;
    await db.insert(schema.oauthTokens).values({
      accessTokenHash: sha256(`vat_${randomBytes(32).toString("base64url")}`),
      refreshTokenHash: sha256(refresh),
      clientId,
      userId,
      scope: "brand:read",
      expiresAt: new Date(Date.now() - 1000),
      createdAt: new Date(Date.now() - 40 * 24 * 3600 * 1000),
    });
    const res = await refreshWith(refresh);
    expect("error" in res && res.error).toBe("invalid_grant");
  });

  it("doesn't let another client burn a refresh token", async () => {
    const other = await registerClient({ redirect_uris: [redirectUri], client_name: "Other client" });
    if ("error" in other) throw new Error(other.error);
    const res = await tokensFor("brand:read");
    const stolen = await exchange({ grant_type: "refresh_token", client_id: other.client_id, refresh_token: res.refresh_token });
    expect("error" in stolen && stolen.error).toBe("invalid_grant");
    expect("error" in (await refreshWith(res.refresh_token))).toBe(false);
  });

  it("uses a refresh token once, even when two refreshes race", async () => {
    const res = await tokensFor("brand:read");
    const results = await Promise.all([refreshWith(res.refresh_token), refreshWith(res.refresh_token)]);
    expect(results.filter((r) => !("error" in r))).toHaveLength(1);
  });
});

describe("access tokens", () => {
  it("rejects missing, malformed, unknown, expired and revoked tokens", async () => {
    expect(await verifyAccessToken(null)).toBeNull();
    expect(await verifyAccessToken("Basic abc")).toBeNull();
    expect(await verifyAccessToken("Bearer vat_unknown")).toBeNull();
    const expired = `vat_${randomBytes(32).toString("base64url")}`;
    await db.insert(schema.oauthTokens).values({
      accessTokenHash: sha256(expired), clientId, userId, scope: "brand:read", expiresAt: new Date(Date.now() - 1000),
    });
    expect(await verifyAccessToken(`Bearer ${expired}`)).toBeNull();
    const res = await tokensFor("brand:read");
    await refreshWith(res.refresh_token); // rotation revokes the old row
    expect(await verifyAccessToken(`Bearer ${res.access_token}`)).toBeNull();
  });
});
