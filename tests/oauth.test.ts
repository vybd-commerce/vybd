import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkClientSecret, redirectUriAllowed, sha256, validRedirectUri, verifyPkce } from "@/lib/identity/oauth";
import { ALL_SCOPES, consentedScopes, narrowScopes, parseRequestedScopes, parseStoredScopes } from "@/lib/identity/scopes";

describe("PKCE", () => {
  const verifier = randomBytes(40).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");

  it("accepts the matching verifier", () => {
    expect(verifyPkce(verifier, challenge)).toBe(true);
  });

  it("rejects a wrong or malformed verifier", () => {
    expect(verifyPkce(randomBytes(40).toString("base64url"), challenge)).toBe(false);
    expect(verifyPkce("short", challenge)).toBe(false);
  });
});

describe("redirect URIs", () => {
  it("allows https and loopback http only", () => {
    expect(validRedirectUri("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(validRedirectUri("http://localhost:6274/callback")).toBe(true);
    expect(validRedirectUri("http://evil.example/cb")).toBe(false);
    expect(validRedirectUri("https://x.com/cb#frag")).toBe(false);
    expect(validRedirectUri("not a url")).toBe(false);
  });
});

describe("loopback redirect ports", () => {
  const registered = ["http://localhost:5555/callback", "https://claude.ai/api/mcp/auth_callback"];

  it("accepts the exact URI or any port on the same loopback host and path", () => {
    expect(redirectUriAllowed(registered, "http://localhost:5555/callback")).toBe(true);
    expect(redirectUriAllowed(registered, "http://localhost:61234/callback")).toBe(true);
    expect(redirectUriAllowed(registered, "https://claude.ai/api/mcp/auth_callback")).toBe(true);
  });

  it("rejects a different host, path or scheme", () => {
    expect(redirectUriAllowed(registered, "http://127.0.0.1:5555/callback")).toBe(false);
    expect(redirectUriAllowed(registered, "http://localhost:5555/other")).toBe(false);
    expect(redirectUriAllowed(registered, "https://localhost:5555/callback")).toBe(false);
    expect(redirectUriAllowed(registered, "https://claude.ai:8443/api/mcp/auth_callback")).toBe(false);
    expect(redirectUriAllowed(registered, "not a url")).toBe(false);
  });
});

describe("scopes", () => {
  it("keeps known scopes in a stable order and drops unknown ones", () => {
    expect(parseRequestedScopes("brand:write brand:read openid")).toEqual(["brand:read", "brand:write"]);
  });

  it("gives a new request with no known scope brand:read only", () => {
    for (const raw of [null, undefined, "", "openid offline_access", "brand:reed", "vybd"]) {
      expect(parseRequestedScopes(raw)).toEqual(["brand:read"]);
    }
  });

  it("fails closed on empty or unknown stored scopes", () => {
    for (const raw of [null, undefined, "", "vybd", "brand:reed", "toString", "constructor", "openid offline_access"]) {
      expect(parseStoredScopes(raw)).toEqual([]);
    }
    expect(parseStoredScopes("workshop brand:read")).toEqual(["brand:read"]);
    // work is vybd-work's scope (its CONTRACT.md §2): contributors' tokens carry it.
    expect(parseStoredScopes("work brand:read")).toEqual(["brand:read", "work"]);
  });

  it("narrows on refresh but never widens or accepts unknown scopes", () => {
    expect(narrowScopes("brand:read", ALL_SCOPES)).toEqual(["brand:read"]);
    expect(narrowScopes("brand:read brand:write", ["brand:read"])).toBeNull();
    expect(narrowScopes("openid", ALL_SCOPES)).toBeNull();
    expect(narrowScopes("brand:read bogus", ["brand:read"])).toBeNull();
    expect(narrowScopes("toString", ALL_SCOPES)).toBeNull();
  });

  it("grants only requested scopes the founder left ticked", () => {
    expect(consentedScopes(ALL_SCOPES, ["brand:read"])).toEqual(["brand:read"]);
    expect(consentedScopes(["brand:read"], ["brand:read", "brand:write"])).toEqual(["brand:read"]);
    expect(consentedScopes(ALL_SCOPES, [])).toEqual([]);
  });
});

describe("checkClientSecret", () => {
  const secret = "secret_test_value_12345";
  const secretHash = sha256(secret);

  it("returns true when client has no secret configured (public client)", () => {
    expect(checkClientSecret({ secretHash: null }, null)).toBe(true);
    expect(checkClientSecret({ secretHash: null }, "any")).toBe(true);
  });

  it("returns true when secret matches using timingSafeEqual", () => {
    expect(checkClientSecret({ secretHash }, secret)).toBe(true);
  });

  it("returns false when secret does not match", () => {
    expect(checkClientSecret({ secretHash }, "wrong_secret")).toBe(false);
    expect(checkClientSecret({ secretHash }, secret.slice(0, -1))).toBe(false);
  });

  it("returns false when secret is missing or null for confidential client", () => {
    expect(checkClientSecret({ secretHash }, null)).toBe(false);
    expect(checkClientSecret({ secretHash }, "")).toBe(false);
  });
});
