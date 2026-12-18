import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { db, schema, sql } from "@/db";
import { defineTool, type Ctx, type ToolOutcome } from "@/lib/contracts";
import { agentCtx, personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { decide, EMPTY_POLICY } from "@/lib/policy/decide";
import { activityView, approvalsView } from "@/lib/surfaces/web";
import { memoryView, tasksView } from "@/lib/surfaces/personal";
import { approvals, registry, runner } from "@/lib/system";

/** M4: each person's private memory, and tasks with handing work on. */

let brandId: string;
let ownerId: string;
let leoId: string;
let samId: string;
let owner: Ctx;
let leo: Ctx;
let sam: Ctx;
/** Leo's own Claude, over MCP. */
let leoClaude: Ctx;
const tag = randomUUID().slice(0, 8);

const run = (tool: string, input: unknown, ctx: Ctx) => runner.run(tool, input, ctx, { idempotencyKey: randomUUID() });
const done = <T = Record<string, unknown>>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};
const user = async (email: string, name: string) => (await db.insert(schema.users).values({ email, name }).returning())[0].id;
const mcp = (c: Ctx, scopes = ["brand:read", "brand:write"]) =>
  agentCtx(personCtx({ brandId: c.brandId, userId: c.principalId, role: c.role, surface: "mcp", scopes }), `mcp:client-${tag}`);

beforeAll(async () => {
  ownerId = await user(`p-owner-${tag}@test.dev`, "Maya");
  brandId = (await createBrand(ownerId, { name: "Personal Co" })).id;
  leoId = await user(`p-leo-${tag}@test.dev`, "Leo");
  samId = await user(`p-sam-${tag}@test.dev`, "Sam");
  await withBrand({ brandId, userId: ownerId }, (tx) =>
    tx.insert(schema.members).values([
      { brandId, userId: leoId, role: "member" },
      { brandId, userId: samId, role: "member" },
    ]),
  );
  owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
  leo = personCtx({ brandId, userId: leoId, role: "member", surface: "web" });
  sam = personCtx({ brandId, userId: samId, role: "member", surface: "web" });
  leoClaude = mcp(leo);
});

afterAll(async () => {
  await sql.end();
});

type Recalled = { total: number; notes: { memoryId: string; title: string | null; text: string; savedBy: string; sharedAsKnowledgeItem: string | null }[] };

describe("private memory", () => {
  it("a member's own Claude saves and recalls notes at once, with no approval", async () => {
    const saved = done<{ memoryId: string }>(await run("remember", { title: "Wick lead", text: "Leo's contact at Lumen Wicks is Priya, prefers email" }, leoClaude));
    done(await run("remember", { text: "Try a cedar and fig scent for spring" }, leo));

    const found = done<Recalled>(await run("recall", { query: "wick contact" }, leoClaude));
    expect(found.total).toBe(1);
    expect(found.notes[0]).toMatchObject({ memoryId: saved.memoryId, title: "Wick lead", savedBy: "their AI" });

    const newest = done<Recalled>(await run("recall", {}, leo));
    expect(newest.notes.map((n) => n.text)).toEqual(["Try a cedar and fig scent for spring", "Leo's contact at Lumen Wicks is Priya, prefers email"]);
    expect(newest.notes[0].savedBy).toBe("the person");
  });

  it("nobody else can read them, not even the owner, and not by querying the table", async () => {
    expect(done<Recalled>(await run("recall", { query: "wick" }, owner)).total).toBe(0);
    expect(done<Recalled>(await run("recall", {}, sam)).total).toBe(0);
    const ownerRows = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.memories));
    expect(ownerRows).toHaveLength(0);
    const leoRows = await withBrand({ brandId, userId: leoId }, (tx) => tx.select().from(schema.memories));
    expect(leoRows.length).toBe(2);

    // Someone else's note can't be edited, forgotten or shared either: it looks missing.
    const id = leoRows[0].id;
    for (const [tool, input] of [
      ["update_memory", { memoryId: id, text: "hijacked" }],
      ["forget", { memoryId: id }],
    ] as const) {
      const out = await run(tool, input, owner);
      expect(out.status).toBe("failed");
      if (out.status === "failed") expect(out.error).toMatch(/isn't in your memory/);
    }
  });

  it("the brand's action log keeps no copy of a note, and Activity leaves memory out", async () => {
    const secretWords = `orchid-${tag}`;
    const out = await run("remember", { text: `Private: ${secretWords}` }, leo);
    expect(out.status).toBe("done");
    const [row] = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.actions).where(eq(schema.actions.id, (out as { actionId: string }).actionId)));
    expect(row.input).toEqual({ private: true });
    expect(JSON.stringify(row)).not.toContain(secretWords);

    const log = (await activityView(owner, { all: true }))!;
    expect(log.some((e) => ["remember", "recall", "update_memory", "forget"].includes(e.tool ?? ""))).toBe(false);
  });

  it("edits and forgets", async () => {
    const { memoryId } = done<{ memoryId: string }>(await run("remember", { text: "draft idea" }, leo));
    done(await run("update_memory", { memoryId, text: "better idea", title: "Idea" }, leo));
    expect(done<Recalled>(await run("recall", { query: "better" }, leo)).notes[0]).toMatchObject({ memoryId, title: "Idea", text: "better idea" });
    done(await run("forget", { memoryId }, leo));
    expect(done<Recalled>(await run("recall", { query: "better" }, leo)).total).toBe(0);
  });

  it("sharing a note asks the owner, shows the exact text, and becomes knowledge once approved", async () => {
    const { memoryId } = done<{ memoryId: string }>(await run("remember", { text: "Lumen Wicks: 6 week lead time, MOQ 500" }, leo));
    const asked = await run("promote_memory", { memoryId, title: "Lumen Wicks terms", text: "Lead time 6 weeks; minimum order 500 wicks." }, leoClaude);
    expect(asked.status).toBe("pending_approval");
    if (asked.status !== "pending_approval") return;

    const card = (await approvalsView(owner)).items.find((i) => i.approvalId === asked.approvalId)!;
    expect(card.knowledge).toMatchObject({ kind: "add", items: [{ title: "Lumen Wicks terms", text: "Lead time 6 weeks; minimum order 500 wicks.", origin: "a private note" }] });
    expect((await memoryView(leo)).notes.find((n) => n.id === memoryId)?.shareWaiting).toBe(true);

    const result = await approvals.decide(asked.approvalId, "approved", owner);
    expect(result.decision).toBe("approved");
    const itemId = (result as { outcome: { output: { itemId: string } } }).outcome.output.itemId;
    const [item] = await withBrand({ brandId, userId: samId }, (tx) => tx.select().from(schema.knowledgeItems).where(eq(schema.knowledgeItems.id, itemId)));
    expect(item).toMatchObject({ title: "Lumen Wicks terms", kind: "note", origin: "Leo's notes", visibility: "brand" });

    const note = done<Recalled>(await run("recall", { query: "lumen" }, leo)).notes.find((n) => n.memoryId === memoryId)!;
    expect(note.sharedAsKnowledgeItem).toBe(itemId);
    // Sharing the same note again is refused instead of making a duplicate.
    const again = await run("promote_memory", { memoryId, title: "Again", text: "Again" }, leo);
    expect(again.status).toBe("pending_approval");
    if (again.status !== "pending_approval") return;
    const second = await approvals.decide(again.approvalId, "approved", owner);
    expect((second as { outcome: ToolOutcome }).outcome.status).toBe("failed");
  });

  it("the owner shares their own note directly on the web", async () => {
    const { memoryId } = done<{ memoryId: string }>(await run("remember", { text: "Pricing idea" }, owner));
    const out = done<{ itemId: string }>(await run("promote_memory", { memoryId, title: "Pricing idea", text: "Bundle 3 candles for $80." }, owner));
    expect(out.itemId).toBeTruthy();
  });

  it("a read-only connection can recall but not save", () => {
    const names = registry.list({ surface: "mcp", scopes: ["brand:read"] }).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["recall", "list_tasks", "get_task", "list_team"]));
    expect(names).not.toEqual(expect.arrayContaining(["remember"]));
    expect(names).not.toContain("add_task");
  });
});

describe("personal changes in policy", () => {
  const action = { tool: "remember", actionClass: "personal" as const, input: {}, estCredits: 0, idempotencyKey: "k" };
  it("always run, even from a connected AI app or after reading outside content", () => {
    const tainted = Object.freeze({ ...leoClaude, tainted: true });
    expect(decide(action, tainted, EMPTY_POLICY).verdict).toBe("auto");
    expect(decide(action, leo, EMPTY_POLICY).verdict).toBe("auto");
  });
  it("a private tool must be a read or a personal change", () => {
    const spec = { description: "x", input: z.object({}), output: z.object({}), scope: "brand:write", estCredits: 0, visibility: "private" as const, private: true, handler: async () => ({}) };
    expect(() => defineTool({ ...spec, name: "bad_private", actionClass: "write_knowledge" })).toThrow(/only read or personal/);
    expect(() => defineTool({ ...spec, name: "ok_private", actionClass: "personal" })).not.toThrow();
  });
});

type Created = { taskId: string; title: string; assignee: { userId: string; name: string }; timesHandedOn: number };
type Listed = { total: number; tasks: { taskId: string; title: string; status: string; givenBy: { name: string }; assignee: { name: string }; version: number }[] };

describe("tasks", () => {
  it("lists the team for picking someone", async () => {
    const { people } = done<{ people: { userId: string; name: string; role: string; you: boolean }[] }>(await run("list_team", {}, leoClaude));
    expect(people.map((p) => p.name)).toEqual(["Maya", "Leo", "Sam"]);
    expect(people.find((p) => p.you)?.name).toBe("Leo");
  });

  it("a task on your own list saves at once, from the web or from Claude", async () => {
    const mine = done<Created>(await run("add_task", { title: "Order wick samples", dueOn: "2027-01-10" }, leoClaude));
    expect(mine).toMatchObject({ assignee: { userId: leoId, name: "Leo" }, timesHandedOn: 0 });
    const list = done<Listed>(await run("list_tasks", {}, leo));
    expect(list.tasks.map((t) => t.title)).toContain("Order wick samples");
  });

  it("giving a teammate a task runs on the web, and asks the owner from Claude", async () => {
    const web = done<Created>(await run("assign_task", { assigneeId: samId, title: "Photograph the new jars", notes: "White background" }, leo));
    expect(web).toMatchObject({ assignee: { name: "Sam" }, timesHandedOn: 1 });

    const asked = await run("assign_task", { assigneeId: samId, title: "Call the jar supplier", dueOn: "2027-01-05" }, leoClaude);
    expect(asked.status).toBe("pending_approval");
    if (asked.status !== "pending_approval") return;
    const card = (await approvalsView(owner)).items.find((i) => i.approvalId === asked.approvalId)!;
    expect(card.setting).toMatchObject({ name: "Give Sam a task", changes: [{ label: "Task", to: "Call the jar supplier" }, { label: "Due", to: "2027-01-05" }] });
    await approvals.decide(asked.approvalId, "approved", owner);

    const samList = done<Listed>(await run("list_tasks", { list: "mine" }, sam));
    expect(samList.tasks.map((t) => t.title).sort()).toEqual(["Call the jar supplier", "Photograph the new jars"]);
    expect(samList.tasks.every((t) => t.givenBy.name === "Leo")).toBe(true);
    const given = done<Listed>(await run("list_tasks", { list: "given" }, leo));
    expect(given.tasks.map((t) => t.title).sort()).toEqual(["Call the jar supplier", "Photograph the new jars"]);
  });

  it("only the people on a task see it; the owner doesn't see others' tasks", async () => {
    const t = done<Created>(await run("assign_task", { assigneeId: samId, title: `Private errand ${tag}` }, leo));
    expect((await run("get_task", { taskId: t.taskId }, owner)).status).toBe("failed");
    expect(done<Listed>(await run("list_tasks", { list: "all", status: "any" }, owner)).tasks.some((x) => x.title.includes(tag))).toBe(false);
    expect((await run("update_task", { taskId: t.taskId, status: "cancelled" }, owner)).status).toBe("failed");
    const rows = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.tasks).where(eq(schema.tasks.id, t.taskId)));
    expect(rows).toHaveLength(0);
    // Nor can anyone make a task that claims to come from someone else.
    await expect(
      withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.tasks).values({ brandId, title: "forged", createdBy: leoId, assigneeId: samId })),
    ).rejects.toThrow();
  });

  it("the assignee marks it done; an edit against an old version is refused", async () => {
    const t = done<Created>(await run("assign_task", { assigneeId: samId, title: "Pack orders" }, leo));
    const out = done<{ version: number; status: string }>(await run("update_task", { taskId: t.taskId, status: "done", baseVersion: 1 }, mcp(sam)));
    expect(out).toMatchObject({ status: "done", version: 2 });
    const stale = await run("update_task", { taskId: t.taskId, notes: "late", baseVersion: 1 }, sam);
    expect(stale.status).toBe("failed");
    const leoSees = done<{ status: string }>(await run("get_task", { taskId: t.taskId }, leo));
    expect(leoSees.status).toBe("done");
  });

  it("work can be handed on at most three times", async () => {
    const a = done<Created>(await run("assign_task", { assigneeId: leoId, title: "Launch plan" }, owner));
    const b = done<Created>(await run("assign_task", { assigneeId: samId, title: "Launch photos", parentId: a.taskId }, leo));
    // Splitting it on your own list doesn't count as handing it on.
    const own = done<Created>(await run("add_task", { title: "Book a studio", parentId: b.taskId }, sam));
    expect(own.timesHandedOn).toBe(2);
    const c = done<Created>(await run("assign_task", { assigneeId: ownerId, title: "Approve photo budget", parentId: own.taskId }, sam));
    expect(c.timesHandedOn).toBe(3);
    const d = await run("assign_task", { assigneeId: leoId, title: "One more hop", parentId: c.taskId }, owner);
    expect(d.status).toBe("failed");
    if (d.status === "failed") expect(d.error).toMatch(/handed on 3 times/);

    const detail = done<{ handedOn: { title: string }[] }>(await run("get_task", { taskId: a.taskId }, leo));
    expect(detail.handedOn.map((x) => x.title)).toEqual(["Launch photos"]);
  });

  it("the owner can switch off giving tasks", async () => {
    done(await run("set_approval_setting", { actionClass: "delegate", mode: "block", baseVersion: 0 }, owner));
    const out = await run("assign_task", { assigneeId: samId, title: "Blocked" }, leo);
    expect(out.status).toBe("blocked");
    // Your own list still works.
    expect((await run("add_task", { title: "Still fine" }, leo)).status).toBe("done");
    done(await run("set_approval_setting", { actionClass: "delegate", mode: "auto", baseVersion: 1 }, owner));
  });

  it("the Tasks page shows the list and the handed-on tasks", async () => {
    const view = await tasksView(leo, { list: "all", status: "any" });
    expect(view.total).toBeGreaterThan(0);
    expect(view.team.map((m) => m.name)).toEqual(["Maya", "Leo", "Sam"]);
  });
});
