import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { POST } from "@/app/api/mcp/route";
import { db, schema, sql } from "@/db";
import { withBrand } from "@/lib/core/tenant";
import { createAuthCode, createBrand, exchangeToken, formatScopes, offeredScopes, registerClient } from "@/lib/identity";

/** Two teammates, two apps, over HTTP: one proposes from a command line, the owner approves on the card in Claude. */

let owner: string;
let member: string;
let brandId: string;

async function app(userId: string, redirectUri: string) {
  const reg = await registerClient({ client_name: "Claude", redirect_uris: [redirectUri] });
  if ("error" in reg) throw new Error(reg.error);
  const verifier = "v".repeat(50);
  const scopes = offeredScopes({ redirectUris: [redirectUri] }, "brand:read brand:write brand:approve");
  const code = await createAuthCode({ clientId: reg.client_id, userId, redirectUri, codeChallenge: createHash("sha256").update(verifier).digest("base64url"), scope: formatScopes(scopes) });
  const tokens = await exchangeToken(new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: reg.client_id, redirect_uri: redirectUri }), null);
  if ("error" in tokens) throw new Error(tokens.error);
  return async (method: string, params: object) => {
    const res = await POST(
      new Request("http://localhost:3000/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${tokens.access_token}`, "mcp-protocol-version": "2025-06-18" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
    expect(res.status).toBe(200);
    return (await res.json()).result;
  };
}

beforeAll(async () => {
  const add = async () => (await db.insert(schema.users).values({ email: `route-${randomUUID()}@test.dev` }).returning())[0].id;
  [owner, member] = [await add(), await add()];
  brandId = (await createBrand(owner, { name: "Rootwell" })).id;
  await withBrand({ brandId, userId: owner }, (tx) => tx.insert(schema.members).values({ brandId, userId: member, role: "member" }));
});
afterAll(async () => {
  await sql.end();
});

it("turns away a call with no sign-in", async () => {
  expect((await POST(new Request("http://localhost:3000/api/mcp", { method: "POST", body: "{}" }))).status).toBe(401);
});

it("a teammate proposes, the owner approves on the card, and the teammate sees it", async () => {
  const cli = await app(member, "http://localhost:3118/callback");
  const claude = await app(owner, "https://claude.ai/api/mcp/auth_callback");
  const listed = async (call: typeof cli) => ((await call("tools/list", {})).tools as { name: string }[]).map((t) => t.name);
  expect(await listed(cli)).not.toContain("decide_approval");
  expect(await listed(claude)).toContain("decide_approval");

  const asked = await cli("tools/call", { name: "update_brief", arguments: { fields: { oneLiner: "Self-watering planters" } } });
  expect(asked.content[0].text).toMatch(/^Waiting for approval/);
  const card = (await claude("tools/call", { name: "review_changes", arguments: {} }))._meta["vybd/view"];
  expect(card.items[0].lines).toEqual([{ label: "One-liner", from: null, to: "Self-watering planters" }]);
  const pressed = await claude("tools/call", { name: "decide_approval", arguments: { token: card.items[0].token, decision: "approved" } });
  expect(pressed.content[0].text).toBe("Approved and saved.");
  expect((await cli("tools/call", { name: "show_brand", arguments: {} })).content[0].text).toMatch(/One-liner: Self-watering planters/);
});
