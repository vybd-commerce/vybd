import { getFile, withBrand } from "@/lib/core";
import { fileForDownload } from "@/lib/knowledge";
import { getPrincipal } from "@/lib/session";
import { memberCtx } from "@/lib/surfaces";

/**
 * Download an uploaded file. Members only, and only when they may see the item made from it (the same visibility
 * rule as search). Always sent as an attachment, never shown inline, so an uploaded file can't run in the app's origin.
 */
export async function GET(_: Request, { params }: RouteContext<"/brands/[brandId]/knowledge/files/[fileId]">) {
  const principal = await getPrincipal();
  if (!principal) return new Response("Sign in first", { status: 401 });
  const { brandId, fileId } = await params;
  const ctx = await memberCtx(principal.userId, brandId);
  if (!ctx || !/^[0-9a-f-]{36}$/i.test(fileId)) return new Response("Not found", { status: 404 });

  const f = await withBrand({ brandId, userId: principal.userId }, (tx) => fileForDownload(tx, ctx, fileId));
  const bytes = f && (await getFile(f.storageKey));
  if (!f || !bytes) return new Response("Not found", { status: 404 });

  const ascii = f.name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": f.mime,
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
