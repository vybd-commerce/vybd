import { sql } from "@/db";

// Liveness plus a database round trip.
export async function GET() {
  try {
    await sql`select 1`;
    return Response.json({ ok: true, db: true });
  } catch {
    return Response.json({ ok: false, db: false }, { status: 503 });
  }
}
