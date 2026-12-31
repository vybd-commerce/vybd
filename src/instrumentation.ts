const STAGED_SWEEP_EVERY_MS = 10 * 60 * 1000;

// Next.js calls register() once per server start. Tracing covers tool calls made in the web process (MCP).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { initTracing } = await import("@/lib/core");
  initTracing({ service: "vybd-web" });

  // Uploads that never became knowledge (rejected, or adding them failed) are deleted here, not in the worker:
  // the files live on the web service's volume, which no other service can mount.
  const { sweepStagedFiles } = await import("@/lib/knowledge");
  const sweep = () =>
    sweepStagedFiles(new Date()).catch((err) => console.error("[web] staged-file sweep failed", err));
  setInterval(sweep, STAGED_SWEEP_EVERY_MS).unref();
}
