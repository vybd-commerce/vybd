// Acts like Claude Desktop against a running agent-vybd, over real HTTP: discovery from the 401, dynamic client
// registration, PKCE sign-in in the browser, token exchange, then MCP tool calls. No Claude and no tunnel needed.
//   pnpm try:mcp start                       registers a client and prints the sign-in URL to open in a browser
//   pnpm try:mcp finish "<redirected URL>"   paste the URL the browser ended on (it holds ?code=); then it reads
//                                            the brief and asks to change the one-liner, which waits for approval
// APP_URL picks the server (default http://localhost:3000). State is kept in the OS temp folder between the two.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
const statePath = path.join(tmpdir(), "agent-vybd-try-mcp.json");
// Claude's own callback isn't reachable here; the browser just shows an error page whose URL carries the code.
const redirectUri = "http://127.0.0.1:6274/callback";
const b64url = (b: Buffer) => b.toString("base64url");

async function json<T>(res: Response): Promise<T> {
  const body = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${res.url}: ${body}`);
  return JSON.parse(body) as T;
}

const [cmd, arg] = process.argv.slice(2);

if (cmd === "start") {
  // 1. An MCP call without a token: the 401 names where the OAuth metadata is.
  const probe = await fetch(`${base}/api/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  const www = probe.headers.get("www-authenticate") ?? "";
  const resourceMeta = /resource_metadata="([^"]+)"/.exec(www)?.[1];
  console.log(`1. POST /api/mcp without a token → ${probe.status}; resource metadata: ${resourceMeta}`);
  if (probe.status !== 401 || !resourceMeta) throw new Error("Expected a 401 naming resource_metadata");

  // 2. Discovery: protected resource → authorization server metadata.
  const resource = await json<{ authorization_servers: string[] }>(await fetch(resourceMeta));
  const as = await json<{ authorization_endpoint: string; token_endpoint: string; registration_endpoint: string; scopes_supported?: string[] }>(
    await fetch(`${resource.authorization_servers[0].replace(/\/$/, "")}/.well-known/oauth-authorization-server`),
  );
  console.log(`2. Discovery: authorize ${as.authorization_endpoint}, token ${as.token_endpoint}`);

  // 3. Dynamic client registration, as Claude does.
  const client = await json<{ client_id: string }>(
    await fetch(as.registration_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "try-mcp (stands in for Claude)", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], token_endpoint_auth_method: "none" }),
    }),
  );
  console.log(`3. Registered client ${client.client_id}`);

  // 4. PKCE and the sign-in URL.
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(12));
  const url = new URL(as.authorization_endpoint);
  for (const [k, v] of Object.entries({ response_type: "code", client_id: client.client_id, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: "S256", state, scope: (as.scopes_supported ?? []).join(" ") })) url.searchParams.set(k, v);
  writeFileSync(statePath, JSON.stringify({ clientId: client.client_id, verifier, state, tokenEndpoint: as.token_endpoint }));
  console.log(`4. Open this, sign in and allow:\n${url}`);
} else if (cmd === "finish" && arg) {
  const saved = JSON.parse(readFileSync(statePath, "utf8")) as { clientId: string; verifier: string; state: string; tokenEndpoint: string };
  const back = new URL(arg);
  if (back.searchParams.get("state") !== saved.state) throw new Error("state doesn't match: start again");
  const code = back.searchParams.get("code");
  if (!code) throw new Error(`No code in that URL (${back.searchParams.get("error") ?? "no error either"})`);

  // 5. Code → token (PKCE verifier, no client secret).
  const token = await json<{ access_token: string; scope: string }>(
    await fetch(saved.tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: saved.clientId, code_verifier: saved.verifier }),
    }),
  );
  console.log(`5. Token issued for scopes: ${token.scope}`);

  // 6. MCP over Streamable HTTP with the bearer token.
  const mcp = new Client({ name: "try-mcp", version: "1.0.0" });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token.access_token}` } } }));
  const tools = (await mcp.listTools()).tools;
  console.log(`6. Tools: ${tools.map((t) => `${t.name}${t.annotations?.readOnlyHint ? " (read-only)" : ""}`).join(", ")}`);
  const text = (r: Awaited<ReturnType<Client["callTool"]>>) => (r.content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("\n");
  // With more than one brand, pick one: BRAND_ID, or the newest (list_brands lists oldest first).
  const brands = JSON.parse(text(await mcp.callTool({ name: "list_brands", arguments: {} }))) as { brands?: { id: string; name: string }[] } | { id: string; name: string }[];
  const list = Array.isArray(brands) ? brands : (brands.brands ?? []);
  const brandId = process.env.BRAND_ID ?? list.at(-1)?.id;
  console.log(`7. list_brands → ${list.map((b) => `${b.name} (${b.id})`).join(", ")}; using ${brandId}`);
  const brief = await mcp.callTool({ name: "get_brief", arguments: { brandId } });
  console.log(`8. get_brief → ${text(brief).slice(0, 300)}`);
  const version = /"version":\s*(\d+)/.exec(text(brief))?.[1];
  const edit = await mcp.callTool({ name: "update_brief", arguments: { brandId, fields: { oneLiner: process.env.ONE_LINER ?? "Plant-wax candles for calm, small homes." }, ...(version && { baseVersion: Number(version) }), reason: "Tried from try-mcp" } });
  console.log(`9. update_brief → ${edit.isError ? "ERROR " : ""}${text(edit)}`);
  await mcp.close();
} else {
  console.log('Usage: pnpm try:mcp start | pnpm try:mcp finish "<redirected URL>"');
}
