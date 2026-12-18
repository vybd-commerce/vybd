import "server-only";
import { inArray } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { withBrand } from "@/lib/core";
import { insights, INTERVIEW_KEEP_DAYS, listInterviews } from "@/lib/interviews";

/** The Interviews page: what the interviews say about the brief, the person's own interviews and the team's shared ones. */

async function names(tx: Tx, ids: string[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map<string, string>();
  const rows = await tx.select({ id: schema.users.id, name: schema.users.name, email: schema.users.email }).from(schema.users).where(inArray(schema.users.id, unique));
  return new Map(rows.map((r) => [r.id, r.name || r.email || "A teammate"]));
}

export async function interviewsView(ctx: Ctx) {
  return withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, async (tx) => {
    const { interviews } = await listInterviews(tx, ctx, { limit: 200 });
    const by = await names(tx, interviews.filter((i) => !i.mine).map((i) => i.userId));
    const cards = interviews.map((i) => ({ ...i, by: i.mine ? null : (by.get(i.userId) ?? "A teammate") }));
    return {
      insights: await insights(tx, ctx),
      mine: cards.filter((i) => i.mine),
      shared: cards.filter((i) => !i.mine),
      keepDays: INTERVIEW_KEEP_DAYS,
    };
  });
}

export type InterviewsView = Awaited<ReturnType<typeof interviewsView>>;
