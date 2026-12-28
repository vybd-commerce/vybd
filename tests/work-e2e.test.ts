import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, ToolOutcome } from "@/lib/contracts";
import { personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { registerClient, sha256 } from "@/lib/identity/oauth";
import { getJob } from "@/lib/jobs";
import { approvals, runner } from "@/lib/system";

/**
 * The app against a real vybd-work, end to end. Opt-in, needs both running locally (see CONSOLIDATION.md):
 *   WORK_E2E=1 WORK_URL=http://localhost:3100 WORK_E2E_DB=postgres://…/vybd_work + the shared service tokens.
 * The app server on :3000 must use this test database, so vybd-work's introspection and webhooks reach it.
 */
const on = Boolean(process.env.WORK_E2E);
const run = (tool: string, input: unknown, ctx: Ctx) => runner.run(tool, input, ctx, { idempotencyKey: randomUUID() });
const done = <T = Record<string, unknown>>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};

let owner: Ctx;
let brandId: string;
let contributorToken: string;
let mcp: Client;

describe.skipIf(!on)("Vybd Work, end to end against a running vybd-work", () => {
  beforeAll(async () => {
    const tag = randomUUID().slice(0, 8);
    const [o] = await db.insert(schema.users).values({ email: `e2e-owner-${tag}@test.dev`, name: "Owner" }).returning();
    const [c] = await db.insert(schema.users).values({ email: `e2e-asha-${tag}@test.dev`, name: "Asha K." }).returning();
    brandId = (await createBrand(o.id, { name: `E2E Snacks ${tag}` })).id;
    owner = personCtx({ brandId, userId: o.id, role: "owner", surface: "web" });

    // The contributor signs in to Vybd Work with the app's OAuth: a token with the work scope.
    const client = await registerClient({ redirect_uris: ["http://localhost:3100/auth/callback"], client_name: "Vybd Work (e2e)" });
    if ("error" in client) throw new Error(client.error);
    contributorToken = `vat_${randomBytes(24).toString("base64url")}`;
    await db.insert(schema.oauthTokens).values({ accessTokenHash: sha256(contributorToken), clientId: client.client_id, userId: c.id, scope: "work", expiresAt: new Date(Date.now() + 3600_000) });

    // Ops approves them as a contributor in vybd-work.
    const work = postgres(process.env.WORK_E2E_DB!, { max: 1 });
    await work`insert into contributors (id, user_id, display_name, email, services, regions, status)
               values (${`ctr_${tag}`}, ${c.id}, 'Asha K.', ${c.email}, '{retail}', '{US}', 'approved')`;
    await work.end();

    mcp = new Client({ name: "e2e-contributor", version: "1.0.0" });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`${process.env.WORK_URL}/api/mcp`), { requestInit: { headers: { authorization: `Bearer ${contributorToken}` } } }));
  });

  afterAll(async () => {
    await mcp?.close();
    await sql.end();
  });

  const job = (id: string) => withBrand({ brandId, userId: owner.principalId }, (tx) => getJob(tx, id));
  async function until(id: string, status: string) {
    for (let i = 0; i < 60; i++) {
      const j = await job(id);
      if (j.status === status) return j;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`job never became ${status}: ${JSON.stringify((await job(id)).history)}`);
  }
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await mcp.callTool({ name, arguments: args });
    const texts = (r.content as { text: string }[]).map((x) => x.text);
    if (r.isError) throw new Error(`${name}: ${texts.join(" ")}`);
    return JSON.parse(texts.at(-1)!);
  };

  it("posts a store check, a contributor does it, and the owner accepts it", async () => {
    const { templates } = done<{ templates: { key: string }[] }>(await run("list_work_templates", {}, owner));
    expect(templates.map((t) => t.key)).toContain("store_check");

    const quoted = done<{ jobId: string; priceCents: number }>(
      await run(
        "post_work",
        {
          template: "store_check",
          details: "Is our granola on the shelf, and at what price?",
          spec: { store: { name: "Whole Foods 4th St", address: { line1: "1 4th St", city: "Austin", country: "US" } }, products: [{ name: "Maple granola" }] },
        },
        owner,
      ),
    );
    expect(quoted.priceCents).toBe(4600);
    const asked = await run("approve_job", { jobId: quoted.jobId }, owner);
    if (asked.status !== "pending_approval") throw new Error(JSON.stringify(asked));
    // BETA_FREE_JOBS=1 in this run: approval starts the job and posts it to vybd-work at once.
    await approvals.decide(asked.approvalId, "approved", owner);
    const posted = await job(quoted.jobId);
    expect(posted).toMatchObject({ status: "in_progress", work: { posted: true } });

    const open = await call("list_open_work", {});
    const brandName = (await withBrand({ brandId, userId: owner.principalId }, (tx) => tx.select().from(schema.brands)))[0].name;
    const task = (open.work as { taskId: string; brand: string }[]).find((t) => t.brand === brandName);
    expect(task, JSON.stringify(open).slice(0, 500)).toBeTruthy();
    const taskId = task!.taskId;
    await call("claim_task", { taskId });
    await until(quoted.jobId, "in_progress");
    await call("submit_task", {
      taskId,
      summary: "Found it on aisle 7, $6.99, four facings.",
      result: { visitedAt: new Date().toISOString(), products: [{ name: "Maple granola", found: true, priceCents: 699, currency: "USD", stock: "ok" }] },
      evidence: [{ kind: "photo", ref: "https://example.com/shelf.jpg" }],
    });
    const delivered = await until(quoted.jobId, "delivered");
    expect(delivered.result?.summary).toBe("Found it on aisle 7, $6.99, four facings.");
    expect(delivered.history.map((h) => h.note)).toEqual(expect.arrayContaining(["Claimed by Asha K."]));

    expect(done(await run("review_job", { jobId: quoted.jobId, accept: true }, owner))).toMatchObject({ status: "accepted" });
    const status = await call("my_status", {});
    expect(JSON.stringify(status)).toMatch(/4000|40/);
  }, 60_000);
});
