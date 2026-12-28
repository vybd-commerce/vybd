import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, ToolOutcome } from "@/lib/contracts";
import { personCtx } from "@/lib/core/ctx";
import { withBrand, withUser } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { checkoutUrlFor, getJob, markJobPaid, opsAct, opsJob, opsQueue, payWithTestCheckout } from "@/lib/jobs";
import { approvals, runner } from "@/lib/system";

/** Jobs: quote (any member), approve (paid_job, always the owner), pay at checkout, an operator does it, the owner reviews. */

const tag = randomUUID().slice(0, 8);
const user = async (email: string, role: "user" | "operator" = "user") => (await db.insert(schema.users).values({ email, role }).returning())[0].id;
const run = (tool: string, input: unknown, ctx: Ctx) => runner.run(tool, input, ctx, { idempotencyKey: randomUUID() });
const done = <T = Record<string, unknown>>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};

let brandId: string;
let owner: Ctx;
let member: Ctx;
let operatorId: string;
let outsiderId: string;

beforeAll(async () => {
  const ownerId = await user(`j-owner-${tag}@test.dev`);
  const memberId = await user(`j-member-${tag}@test.dev`);
  operatorId = await user(`j-ops-${tag}@test.dev`, "operator");
  outsiderId = await user(`j-out-${tag}@test.dev`);
  brandId = (await createBrand(ownerId, { name: "Jobs Co" })).id;
  await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: memberId, role: "member" }));
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  member = personCtx({ brandId, userId: memberId, role: "member", surface: "web" });
});

afterEach(() => {
  delete process.env.BETA_FREE_JOBS;
});

afterAll(async () => {
  await sql.end();
});

/** A quoted job, approved by the owner through the Approvals inbox. Returns its id and the approval's output. */
async function approvedJob(details = "200 amber jars, 8oz, under $1 each") {
  const quote = done<{ jobId: string; status: string; priceCents: number }>(await run("quote_job", { type: "find_suppliers", details }, member));
  expect(quote).toMatchObject({ status: "quoted", priceCents: 14_900 });
  const asked = await run("approve_job", { jobId: quote.jobId }, owner);
  // Spending money always waits for the owner, even the owner's own click.
  expect(asked.status).toBe("pending_approval");
  if (asked.status !== "pending_approval") throw new Error("unreachable");
  const decided = await approvals.decide(asked.approvalId, "approved", owner);
  return { jobId: quote.jobId, decided };
}

describe("jobs", () => {
  it("quotes for any member and waits for the owner to approve and pay", async () => {
    const { jobId, decided } = await approvedJob();
    expect(decided).toMatchObject({ outcome: { status: "done", output: { checkoutUrl: expect.stringContaining(`/brands/${brandId}/jobs/${jobId}/checkout`) } } });
    const job = await withBrand({ brandId, userId: owner.principalId }, (tx) => getJob(tx, jobId));
    expect(job).toMatchObject({ status: "quoted", awaitingPayment: true });
    expect(await withBrand({ brandId, userId: owner.principalId }, (tx) => checkoutUrlFor(tx, owner, jobId))).toContain("/checkout");
    await expect(withBrand({ brandId, userId: member.principalId }, (tx) => checkoutUrlFor(tx, member, jobId))).rejects.toMatchObject({ status: 403 });
  });

  it("starts the job once payment is confirmed, once, and only for the job's own checkout", async () => {
    const { jobId } = await approvedJob();
    const session = await withBrand({ brandId, userId: owner.principalId }, (tx) => payWithTestCheckout(tx, owner, jobId));
    expect(await markJobPaid(jobId, "cs_someone_else", null)).toBe("mismatch");
    expect(await markJobPaid(jobId, session, null)).toBe("ok");
    expect(await markJobPaid(jobId, session, null)).toBe("already");
    const job = await withBrand({ brandId, userId: owner.principalId }, (tx) => getJob(tx, jobId));
    expect(job.status).toBe("in_progress");
    expect(job.history.filter((h) => h.kind === "status").map((h) => h.to)).toEqual(["quoted", "approved", "in_progress"]);
  });

  it("lets operators, and only operators, see and work every brand's jobs", async () => {
    const { jobId } = await approvedJob();
    const session = await withBrand({ brandId, userId: owner.principalId }, (tx) => payWithTestCheckout(tx, owner, jobId));
    await markJobPaid(jobId, session, null);

    expect(await opsQueue(outsiderId)).toEqual([]);
    await expect(opsJob(outsiderId, jobId)).rejects.toMatchObject({ status: 404 });
    await expect(opsAct(outsiderId, jobId, { claim: true })).rejects.toMatchObject({ status: 404 });
    const outsiderSees = await withUser(outsiderId, (tx) => tx.select().from(schema.jobs).where(eq(schema.jobs.id, jobId)));
    expect(outsiderSees).toEqual([]);

    expect((await opsQueue(operatorId)).find((j) => j.id === jobId)).toMatchObject({ brand_name: "Jobs Co", status: "in_progress" });
    await opsAct(operatorId, jobId, { claim: true });
    await opsAct(operatorId, jobId, { progress: "Contacted 6 suppliers" });
    await opsAct(operatorId, jobId, { deliver: { summary: "Three suppliers fit.", links: ["https://example.com/report"] } });
    const job = done<{ status: string; result: unknown }>(await run("get_job", { jobId }, owner));
    expect(job).toMatchObject({ status: "delivered", result: { summary: "Three suppliers fit.", links: ["https://example.com/report"] } });
  });

  it("lets the owner accept delivered work, and sends a member's review to the owner", async () => {
    const { jobId } = await approvedJob();
    const session = await withBrand({ brandId, userId: owner.principalId }, (tx) => payWithTestCheckout(tx, owner, jobId));
    await markJobPaid(jobId, session, null);
    await opsAct(operatorId, jobId, { deliver: { summary: "Done.", links: [] } });

    expect((await run("review_job", { jobId, accept: true }, member)).status).toBe("pending_approval");
    expect(done(await run("review_job", { jobId, accept: false, changes: "Add a US supplier" }, owner))).toMatchObject({ status: "in_progress" });
    await opsAct(operatorId, jobId, { deliver: { summary: "Added one in Ohio.", links: [] } });
    expect(done(await run("review_job", { jobId, accept: true }, owner))).toMatchObject({ status: "accepted" });
  });

  it("runs free during the beta, and cancels only unpaid jobs", async () => {
    process.env.BETA_FREE_JOBS = "1";
    const { jobId, decided } = await approvedJob();
    expect(decided).toMatchObject({ outcome: { status: "done", output: { checkoutUrl: null, job: { status: "in_progress" } } } });
    const out = await run("cancel_job", { jobId }, owner);
    expect(out.status).toBe("failed");

    const quote = done<{ jobId: string }>(await run("quote_job", { type: "supplier_visit", details: "Visit the Ningbo factory" }, member));
    expect(done(await run("cancel_job", { jobId: quote.jobId }, owner))).toMatchObject({ status: "cancelled" });
  });

  it("starts a job from a signed Stripe webhook, and ignores an unsigned one", async () => {
    const [job] = await withBrand({ brandId, userId: owner.principalId }, (tx) =>
      tx.insert(schema.jobs).values({ brandId, type: "find_suppliers", priceCents: 14_900, etaDays: 7, checkoutSession: `cs_test_${tag}` }).returning(),
    );
    process.env.STRIPE_SECRET_KEY = "sk_test_not_used_for_calls";
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
    try {
      const { POST } = await import("@/app/api/stripe/webhook/route");
      const { default: Stripe } = await import("stripe");
      const payload = JSON.stringify({
        id: "evt_1",
        object: "event",
        type: "checkout.session.completed",
        data: { object: { id: `cs_test_${tag}`, object: "checkout.session", payment_status: "paid", payment_intent: "pi_1", metadata: { jobId: job.id } } },
      });
      const header = new Stripe("sk_test_x").webhooks.generateTestHeaderString({ payload, secret: "whsec_test" });
      const post = (sig: string) => POST(new Request("http://x/api/stripe/webhook", { method: "POST", body: payload, headers: { "stripe-signature": sig } }));
      expect((await post("t=1,v1=forged")).status).toBe(400);
      expect((await post(header)).status).toBe(200);
      const after = await withBrand({ brandId, userId: owner.principalId }, (tx) => getJob(tx, job.id));
      expect(after.status).toBe("in_progress");
    } finally {
      delete process.env.STRIPE_SECRET_KEY;
      delete process.env.STRIPE_WEBHOOK_SECRET;
    }
  });

  it("refuses a job type that doesn't exist", async () => {
    expect((await run("quote_job", { type: "build_me_a_rocket", details: "x" }, member)).status).toBe("denied");
  });
});
