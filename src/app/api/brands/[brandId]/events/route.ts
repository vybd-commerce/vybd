import { listeningReady, subscribe } from "@/lib/core";
import { getPrincipal } from "@/lib/session";
import { memberCtx } from "@/lib/surfaces";

/**
 * The workspace's live feed (P0-16): Server-Sent Events for one brand. Members only. It sends each event's name
 * and time, nothing else; the page then re-reads what it shows through RLS, so this feed can't leak content.
 */
export async function GET(req: Request, { params }: RouteContext<"/api/brands/[brandId]/events">) {
  const principal = await getPrincipal();
  if (!principal) return new Response("Sign in first", { status: 401 });
  const { brandId } = await params;
  const ctx = await memberCtx(principal.userId, brandId);
  if (!ctx) return new Response("Not found", { status: 404 });

  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: string) => {
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };
      const unsubscribe = subscribe(brandId, (e) => send(`event: change\ndata: ${JSON.stringify({ name: e.name, at: e.at })}\n\n`));
      // A comment line every 20 s keeps proxies from closing an idle stream.
      const ping = setInterval(() => send(": ping\n\n"), 20_000);
      cleanup = () => {
        clearInterval(ping);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      };
      req.signal.addEventListener("abort", () => cleanup());
      await listeningReady();
      send("retry: 3000\nevent: ready\ndata: {}\n\n");
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" },
  });
}
