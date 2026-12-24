import { appUrl } from "@/lib/core";

/** How each AI app connects to Vybd. The address is the same for all of them. */
export function connectInfo() {
  const url = `${appUrl()}/api/mcp`;
  // Claude opens its "Add custom connector" box with these filled in (claude.com/docs, "Share an install link").
  const params = new URLSearchParams({ modal: "add-custom-connector", connectorName: "Vybd", connectorUrl: url });
  return {
    url,
    claude: `https://claude.ai/customize/connectors?${params}`,
    commands: [
      { name: "Claude Code", command: `claude mcp add --transport http vybd ${url}`, then: "Then run /mcp, choose vybd and sign in." },
      { name: "Codex", command: `codex mcp add vybd --url ${url}`, then: "Then run codex mcp login vybd." },
      { name: "Cursor", command: JSON.stringify({ mcpServers: { vybd: { url } } }), then: "Add it to ~/.cursor/mcp.json, then click Connect." },
    ],
  };
}
