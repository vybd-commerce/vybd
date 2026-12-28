import { NextResponse } from "next/server";
import { withBrand } from "@/lib/core";
import { checkoutUrlFor } from "@/lib/jobs";
import { requirePrincipal } from "@/lib/session";
import { memberCtx } from "@/lib/surfaces";

/** The owner's "Pay" link: sends them to the checkout for an approved job. */
export async function GET(_req: Request, { params }: RouteContext<"/brands/[brandId]/jobs/[jobId]/pay">) {
  const { brandId, jobId } = await params;
  const { userId } = await requirePrincipal(`/brands/${brandId}/jobs/${jobId}`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) return new NextResponse("Not found", { status: 404 });
  try {
    const url = await withBrand({ brandId, userId }, (tx, role) => checkoutUrlFor(tx, { ...ctx, role }, jobId));
    return NextResponse.redirect(url, 303);
  } catch (err) {
    const status = (err as { status?: number }).status ?? 500;
    if (status >= 500) throw err;
    return NextResponse.redirect(new URL(`/brands/${brandId}/jobs/${jobId}?notice=${encodeURIComponent((err as Error).message)}`, _req.url), 303);
  }
}
