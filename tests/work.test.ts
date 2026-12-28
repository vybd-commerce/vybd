import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, ToolOutcome } from "@/lib/contracts";
import { personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { registerClient, sha256 } from "@/lib/identity/oauth";
import { getJob, markJobPaid, payWithTestCheckout, postPendingWork } from "@/lib/jobs";
import { approvals, registry, runner } from "@/lib/system";
import { FAKE_TEMPLATES, clearTemplateCache, setWorkClient, signWork, type FakeWork } from "@/lib/work";
import { WebhookEvent } from "@/lib/work/contract";
import { POST as webhook } from "@/app/api/work/webhook/route";
import { POST as introspect } from "@/app/oauth/introspect/route";

/** Vybd Work (vybd-work CONTRACT.md v1): post work, pay, engagement, signed webhooks, owner decisions, introspection. */

const SECRET = "whsec_work_test";
const SERVICE = "svc_agent_test";
const tag = randomUUID().slice(0, 8);
const user = async (email: string) => (await db.insert(schema.users).values({ email, name: email.split("@")[0] }).returning())[0].id;
const run = (tool: string, input: unknown, ctx: Ctx) => runner.run(tool, input, ctx, { idempotencyKey: randomUUID() });
const done = <T = Record<string, unknown>>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};
const approve = async (tool: string, input: unknown, ctx: Ctx) => {
  const asked = await run(tool, input, ctx);
  if (asked.status !== "pending_approval") throw new Error(`expected pending_approval, got ${JSON.stringify(asked)}`);
  return approvals.decide(asked.approvalId, "approved", owner);
};

let brandId: string;
let owner: Ctx;
let member: Ctx;
let fake: FakeWork;

beforeAll(async () => {
  process.env.AGENT_WEBHOOK_SECRET = SECRET;
  process.env.AGENT_SERVICE_TOKEN = SERVICE;
  const ownerId = await user(`w-owner-${tag}@test.dev`);
  const memberId = await user(`w-member-${tag}@test.dev`);
  brandId = (await createBrand(ownerId, { name: "Work Co" })).id;
  await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: memberId, role: "member" }));
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  member = personCtx({ brandId, userId: memberId, role: "member", surface: "web" });
});

beforeEach(() => {
  fake = setWorkClient() as FakeWork;
  clearTemplateCache();
});

afterAll(async () => {
  await sql.end();
});

const job = (id: string) => withBrand({ brandId, userId: owner.principalId }, (tx) => getJob(tx, id));

function send(body: Record<string, unknown>, opts: { delivery?: string; signature?: string } = {}) {
  const raw = JSON.stringify(body);
  return webhook(
    new Request("http://app/api/work/webhook", {
      method: "POST",
      body: raw,
      headers: { "X-Vybd-Delivery": opts.delivery ?? randomUUID(), "X-Vybd-Signature": opts.signature ?? signWork(SECRET, raw), "X-Vybd-Event": String(body.event) },
    }),
  );
}

const event = (jobId: string, engagementId: string, e: Partial<WebhookEvent> & { event: WebhookEvent["event"] }) => ({
  engagementId,
  jobId,
  at: new Date().toISOString(),
  engagement: { state: "open" },
  contributor: { id: "ctr_1", displayName: "Asha K." },
  ...e,
});

/** A one-off store check, quoted by a member, approved and paid (test checkout), posted to vybd-work. */
async function paidStoreCheck() {
  const quoted = done<{ jobId: string; priceCents: number; fulfiller: string }>(
    await run("post_work", { template: "store_check", details: "Check our shelf at the Whole Foods on 4th St" }, member),
  );
  await approve("approve_job", { jobId: quoted.jobId }, owner);
  const session = await withBrand({ brandId, userId: owner.principalId }, (tx) => payWithTestCheckout(tx, owner, quoted.jobId));
  expect(await markJobPaid(quoted.jobId, session, null)).toBe("ok");
  return quoted;
}

describe("Vybd Work", () => {
  it("lists templates, with how each is paid", async () => {
    const { templates } = done<{ templates: { key: string; pricing: string }[] }>(await run("list_work_templates", {}, member));
    expect(templates.map((t) => t.key)).toEqual(FAKE_TEMPLATES.map((t) => t.key));
    expect(templates[0].pricing).toBe("$40 per task, plus a 15% Vybd fee");
  });

  it("quotes one-off work at the reward plus the fee, and posts it as a prepaid engagement once paid", async () => {
    const quoted = await paidStoreCheck();
    expect(quoted).toMatchObject({ fulfiller: "ecosystem", priceCents: 4600 });
    expect(await postPendingWork()).toBeGreaterThanOrEqual(1);
    const create = fake.calls.find((c) => c.name === "createEngagement")!;
    expect(create.args[0]).toMatchObject({
      jobId: quoted.jobId,
      brand: { id: brandId, name: "Work Co" },
      postedBy: owner.principalId,
      template: "store_check",
      prepaid: true,
      spec: { details: "Check our shelf at the Whole Foods on 4th St" },
    });
    expect(create.args[1]).toBe(`job:${quoted.jobId}`);
    const j = await job(quoted.jobId);
    expect(j).toMatchObject({ status: "in_progress", work: { posted: true } });
    expect(await postPendingWork()).toBe(0);
  });

  it("follows the contributor's work through signed webhooks, once per delivery", async () => {
    const { jobId } = await paidStoreCheck();
    await postPendingWork();
    const eng = [...fake.engagements.entries()].find(([, e]) => e.jobId === jobId)![0];

    expect((await send(event(jobId, eng, { event: "task.claimed" }), { signature: "t=1,v1=00" })).status).toBe(401);
    expect((await send(event(jobId, "eng_other", { event: "task.claimed" }))).status).toBe(200);
    const claim = { delivery: randomUUID() };
    expect((await send(event(jobId, eng, { event: "task.claimed" }), claim)).status).toBe(200);
    expect(await (await send(event(jobId, eng, { event: "task.claimed" }), claim)).json()).toMatchObject({ result: "duplicate" });
    expect(await (await send({ event: "something.new", jobId })).json()).toEqual({ ignored: true });

    const submitted = event(jobId, eng, {
      event: "task.submitted",
      task: { id: "tsk_1", state: "submitted", title: "Store check", submission: { summary: "Shelf is stocked, price tag missing.", evidenceCount: 6 } },
    });
    expect((await send(submitted)).status).toBe(200);
    const j = await job(jobId);
    expect(j).toMatchObject({ status: "delivered", result: { summary: "Shelf is stocked, price tag missing.", links: [] } });
    expect(j.history.map((h) => h.note).filter(Boolean)).toEqual(expect.arrayContaining(["Claimed by Asha K.", "Asha K. submitted the work with 6 pieces of evidence"]));
    // The contributor's words are outside content: reading the job or the engagement taints the run.
    expect(registry.get("get_job")?.readsExternal).toBe(true);
    expect(registry.get("get_work")?.readsExternal).toBe(true);
  });

  it("sends the owner's review to vybd-work, and the confirming webhook changes nothing more", async () => {
    const { jobId } = await paidStoreCheck();
    await postPendingWork();
    const [eng, e] = [...fake.engagements.entries()].find(([, x]) => x.jobId === jobId)!;
    await send(event(jobId, eng, { event: "task.submitted", task: { id: e.taskId!, state: "submitted", title: "Store check", submission: { summary: "Done", evidenceCount: 1 } } }));

    expect((await run("review_job", { jobId, accept: true }, member)).status).toBe("pending_approval");
    expect(done(await run("review_job", { jobId, accept: false, changes: "Need the price tag photo" }, owner))).toMatchObject({ status: "in_progress" });
    expect(fake.calls.find((c) => c.name === "reviewTask")?.args).toEqual([e.taskId, { decision: "changes", note: "Need the price tag photo" }, owner.principalId]);
    await send(event(jobId, eng, { event: "task.submitted", task: { id: e.taskId!, state: "submitted", title: "Store check", submission: { summary: "Added it", evidenceCount: 7 } } }));
    expect(done(await run("review_job", { jobId, accept: true }, owner))).toMatchObject({ status: "accepted" });
    expect((await send(event(jobId, eng, { event: "task.accepted", task: { id: e.taskId!, state: "accepted", title: "Store check" } }))).status).toBe(200);
    expect((await job(jobId)).status).toBe("accepted");
  });

  it("asks vybd-work to retry a webhook for a job it hasn't linked yet", async () => {
    const quoted = done<{ jobId: string }>(await run("post_work", { template: "store_check", details: "x" }, member));
    expect((await send(event(quoted.jobId, "eng_x", { event: "task.claimed" }))).status).toBe(200);
    await approve("approve_job", { jobId: quoted.jobId }, owner);
    const session = await withBrand({ brandId, userId: owner.principalId }, (tx) => payWithTestCheckout(tx, owner, quoted.jobId));
    await markJobPaid(quoted.jobId, session, null);
    expect((await send(event(quoted.jobId, "eng_x", { event: "task.claimed" }))).status).toBe(503);
  });

  it("runs ongoing work billed: posted on approval, outcomes verified by the owner, charges collected", async () => {
    const quoted = done<{ jobId: string; priceCents: number }>(
      await run("post_work", { template: "b2b_sales_rep", details: "Sell to independent grocers in Ohio", terms: { territory: "Ohio" } }, member),
    );
    expect(quoted.priceCents).toBe(0);
    const decided = await approve("approve_job", { jobId: quoted.jobId }, owner);
    expect(decided).toMatchObject({ outcome: { status: "done", output: { checkoutUrl: null, job: { status: "in_progress", work: { posted: true } } } } });
    const [eng, e] = [...fake.engagements.entries()].find(([, x]) => x.jobId === quoted.jobId)!;
    expect(e).toMatchObject({ prepaid: false, terms: { territory: "Ohio" } });

    const outcome = { id: "out_1", kind: "deal_closed", state: "reported" as const, valueCents: 4_200_000, quantity: null, summary: "Acme Foods, invoice 1001" };
    await send(event(quoted.jobId, eng, { event: "outcome.reported", engagement: { state: "active" }, outcome }));
    expect((await job(quoted.jobId)).status).toBe("in_progress");

    await approve("verify_outcome", { jobId: quoted.jobId, outcomeId: "out_1", decision: "verify", valueCents: 3_800_000 }, owner);
    expect(fake.calls.find((c) => c.name === "verifyOutcome")?.args).toEqual(["out_1", { decision: "verify", valueCents: 3_800_000 }, owner.principalId]);
    expect((await run("verify_outcome", { jobId: quoted.jobId, outcomeId: "out_1", decision: "reject" }, owner)).status).toBe("pending_approval");

    const charge = { id: "chg_1", amountCents: 334_400, currency: "usd", lines: [{ description: "8% of $38,000", amountCents: 334_400 }], dueAt: new Date().toISOString() };
    await send(event(quoted.jobId, eng, { event: "charge.due", engagement: { state: "active" }, charge }));
    expect(fake.calls.find((c) => c.name === "chargePaid")?.args[0]).toBe("chg_1");

    await send(event(quoted.jobId, eng, { event: "engagement.ended", engagement: { state: "ended" } }));
    expect((await job(quoted.jobId)).status).toBe("accepted");
  });

  it("answers vybd-work's token introspection, only with its service token", async () => {
    const client = await registerClient({ redirect_uris: ["https://work.vybd.ai/oauth/callback"], client_name: "Vybd Work" });
    if ("error" in client) throw new Error(client.error);
    const workToken = `vat_${randomBytes(24).toString("base64url")}`;
    const brandToken = `vat_${randomBytes(24).toString("base64url")}`;
    const exp = new Date(Date.now() + 3600_000);
    await db.insert(schema.oauthTokens).values([
      { accessTokenHash: sha256(workToken), clientId: client.client_id, userId: member.principalId, scope: "work", expiresAt: exp },
      { accessTokenHash: sha256(brandToken), clientId: client.client_id, userId: member.principalId, scope: "brand:read", expiresAt: exp },
    ]);
    const ask = (token: string, auth = SERVICE) =>
      introspect(new Request("http://app/oauth/introspect", { method: "POST", body: new URLSearchParams({ token }), headers: { authorization: `Bearer ${auth}` } }));
    expect((await ask(workToken, "wrong_token_same_len")).status).toBe(401);
    expect(await (await ask(workToken)).json()).toMatchObject({ active: true, sub: member.principalId, scope: "work", email: `w-member-${tag}@test.dev` });
    const brand = await (await ask(brandToken)).json();
    expect(brand).toMatchObject({ active: true, scope: "brand:read" });
    expect(brand.email).toBeUndefined();
    expect(await (await ask("vat_nope")).json()).toEqual({ active: false });
  });
});
