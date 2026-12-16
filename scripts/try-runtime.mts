// Local check of durable runs (P0-11), against the dev database and a running `pnpm worker`.
//   start "<message>"   make a test user + brand and start a run; prints ids
//   status <runId>      print the run's status and its conversation
//   approve <runId>     approve what the run is waiting for, as the brand owner
import { randomBytes } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { db, schema, sql } from "@/db";
import { personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand, listBrands } from "@/lib/identity/brands";
import { approvals, runtime } from "@/lib/system";

const [cmd, arg] = process.argv.slice(2);
async function ctxFor(runId: string) {
  const [u] = await db.select().from(schema.users).where(eq(schema.users.email, process.env.TRY_EMAIL!));
  const brands = await listBrands(u.id);
  for (const b of brands) {
    const ctx = personCtx({ brandId: b.id, userId: u.id, role: b.role, surface: "web" });
    if (await runtime.getRun(runId, ctx)) return ctx;
  }
  throw new Error("Run not found for TRY_EMAIL");
}

if (cmd === "start") {
  const email = `try-${randomBytes(3).toString("hex")}@test.dev`;
  const [u] = await db.insert(schema.users).values({ email }).returning();
  const brand = await createBrand(u.id, { name: "Rootwell (try)" });
  const ctx = personCtx({ brandId: brand.id, userId: u.id, role: "owner", surface: "web" });
  const [agent] = await withBrand({ brandId: brand.id, userId: u.id }, (tx) => tx.select().from(schema.agents).where(eq(schema.agents.kind, "brand")));
  const { runId } = await runtime.startRun({ agentId: agent.id, message: arg }, ctx);
  console.log(JSON.stringify({ email, runId }));
} else if (cmd === "status") {
  const ctx = await ctxFor(arg);
  const run = await runtime.getRun(arg, ctx);
  const msgs = await withBrand({ brandId: ctx.brandId, userId: ctx.principalId }, async (tx) => {
    const [r] = await tx.select().from(schema.runs).where(eq(schema.runs.id, arg));
    return tx.select({ role: schema.messages.role, content: schema.messages.content }).from(schema.messages).where(eq(schema.messages.conversationId, r.conversationId!)).orderBy(asc(schema.messages.createdAt));
  });
  console.log(JSON.stringify({ status: run?.status, messages: msgs.map((m) => `${m.role}: ${m.content}`) }, null, 2));
} else if (cmd === "approve") {
  const ctx = await ctxFor(arg);
  const run = await runtime.getRun(arg, ctx);
  if (run?.waitingFor?.kind !== "approval") throw new Error(`Run is ${run?.status}, not waiting`);
  const res = await approvals.decide(run.waitingFor.approvalId, "approved", ctx);
  console.log(JSON.stringify({ decision: res.decision }));
} else {
  console.log("usage: start <message> | status <runId> | approve <runId>  (status/approve need TRY_EMAIL)");
}
await sql.end();
process.exit(0);
