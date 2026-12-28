import { timingSafeEqual } from "node:crypto";
import { introspectToken } from "@/lib/identity";

/**
 * RFC 7662 token introspection for vybd-work (its CONTRACT.md §2). Only vybd-work calls it, with AGENT_SERVICE_TOKEN.
 * Email and name are only given out for tokens that carry the work scope.
 */
export async function POST(req: Request) {
  const expected = process.env.AGENT_SERVICE_TOKEN;
  const got = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] ?? "";
  if (!expected || got.length !== expected.length || !timingSafeEqual(Buffer.from(got), Buffer.from(expected))) {
    return Response.json({ error: "invalid_client" }, { status: 401 });
  }
  const form = await req.formData().catch(() => null);
  const token = form?.get("token");
  if (typeof token !== "string" || !token) return Response.json({ active: false });
  return Response.json(await introspectToken(token), { headers: { "cache-control": "no-store" } });
}
