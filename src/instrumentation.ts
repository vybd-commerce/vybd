// Next.js calls register() once per server start. Tracing covers tool calls made in the web process (MCP).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { initTracing } = await import("@/lib/core");
  initTracing({ service: "agent-vybd-web" });
}
