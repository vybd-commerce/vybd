import { protectedResourceMetadata } from "@/lib/identity";

export function GET() {
  return Response.json(protectedResourceMetadata(), { headers: { "Access-Control-Allow-Origin": "*" } });
}
