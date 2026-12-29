import { randomUUID } from "node:crypto";
import { sql as q } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, ToolOutcome } from "@/lib/contracts";
import { personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { runner } from "@/lib/system";

/** Lanes: areas of work one teammate owns at a time, over the private task lists. */

const tag = randomUUID().slice(0, 8);
const user = async (name: string) => (await db.insert(schema.users).values({ email: `lane-${name}-${tag}@test.dev`, name }).returning())[0].id;
const run = (tool: string, input: unknown, ctx: Ctx) => runner.run(tool, input, ctx, { idempotencyKey: randomUUID() });
const done = <T = Record<string, unknown>>(o: ToolOutcome) => {
  if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
  return o.output as T;
};
type Lane = { key: string; title: string; owner: { userId: string; name: string } | null; you: boolean; open: number; done: number };
const lanes = async (ctx: Ctx) => done<{ lanes: Lane[] }>(await run("list_lanes", {}, ctx)).lanes;
const lane = async (ctx: Ctx, key: string) => (await lanes(ctx)).find((l) => l.key === key)!;

let brandId: string;
let owner: Ctx;
let asha: Ctx;
let ben: Ctx;

beforeAll(async () => {
  const [o, a, b] = [await user("Olive"), await user("Asha"), await user("Ben")];
  brandId = (await createBrand(o, { name: "Lane Co" })).id;
  await withBrand({ brandId, userId: o }, (tx) =>
    tx.insert(schema.members).values([
      { brandId, userId: a, role: "member" },
      { brandId, userId: b, role: "member" },
    ]),
  );
  owner = personCtx({ brandId, userId: o, role: "owner", surface: "web" });
  asha = personCtx({ brandId, userId: a, role: "member", surface: "web" });
  ben = personCtx({ brandId, userId: b, role: "member", surface: "web" });
});

afterAll(async () => {
  await sql.end();
});

describe("lanes", () => {
  it("starts every brand with the default lanes, owned by nobody", async () => {
    expect((await lanes(asha)).map((l) => [l.key, l.owner])).toEqual([
      ["positioning", null],
      ["research", null],
      ["product", null],
      ["sourcing", null],
    ]);
  });

  it("lets one person claim a lane, and tells the next who has it", async () => {
    expect(done(await run("claim_lane", { laneKey: "research" }, asha))).toMatchObject({ title: "Research", changed: true });
    expect(done(await run("claim_lane", { laneKey: "research" }, asha))).toMatchObject({ changed: false });
    const taken = await run("claim_lane", { laneKey: "research" }, ben);
    expect(taken.status).toBe("failed");
    expect(JSON.stringify(taken)).toContain("Asha owns the Research lane");
    expect(await lane(ben, "research")).toMatchObject({ owner: { name: "Asha" }, you: false });
    expect(await lane(asha, "research")).toMatchObject({ you: true });
  });

  it("frees a lane only for its owner or the brand's owner and admins", async () => {
    await run("claim_lane", { laneKey: "sourcing" }, asha);
    expect(JSON.stringify(await run("release_lane", { laneKey: "sourcing" }, ben))).toContain("Only Asha");
    expect(done(await run("release_lane", { laneKey: "sourcing" }, owner))).toMatchObject({ owner: null, changed: true });
    expect(done(await run("claim_lane", { laneKey: "sourcing" }, ben))).toMatchObject({ changed: true });
    expect(done(await run("release_lane", { laneKey: "sourcing" }, ben))).toMatchObject({ changed: true });
  });

  it("holds the claim rules in the database too", async () => {
    // Ben tries to take Asha's lane straight in SQL: row-level security matches no row.
    const moved = await withBrand({ brandId, userId: ben.principalId }, (tx) =>
      tx.execute(q`update lanes set owner_id = ${ben.principalId} where brand_id = ${brandId} and key = 'research' returning id`),
    );
    expect(moved.length).toBe(0);
    await expect(
      withBrand({ brandId, userId: ben.principalId }, (tx) => tx.insert(schema.lanes).values({ brandId, key: "sneaky", title: "Sneaky" })),
    ).rejects.toThrow();
  });

  it("counts every teammate's tasks in a lane, but shows each person only their own", async () => {
    const mine = done<{ taskId: string }>(await run("add_task", { title: "Interview five buyers", laneKey: "research" }, asha));
    done(await run("add_task", { title: "Ben's secret research", laneKey: "Research" }, ben));
    done(await run("add_task", { title: "No lane" }, ben));
    expect(await lane(owner, "research")).toMatchObject({ open: 2, done: 0 });

    const seen = done<{ tasks: { title: string; lane: { key: string } | null }[] }>(await run("list_tasks", { laneKey: "research" }, asha)).tasks;
    expect(seen.map((t) => t.title)).toEqual(["Interview five buyers"]);
    expect(seen[0].lane).toEqual({ key: "research", title: "Research" });

    done(await run("update_task", { taskId: mine.taskId, status: "done" }, asha));
    expect(await lane(ben, "research")).toMatchObject({ open: 1, done: 1 });
    done(await run("update_task", { taskId: mine.taskId, laneKey: null }, asha));
    expect(await lane(ben, "research")).toMatchObject({ open: 1, done: 0 });
  });

  it("keeps work in its lane when it's handed on", async () => {
    const parent = done<{ taskId: string }>(await run("add_task", { title: "Find a co-packer", laneKey: "sourcing" }, asha));
    const given = done<{ taskId: string }>(await run("assign_task", { assigneeId: ben.principalId, title: "Call three co-packers", parentId: parent.taskId }, asha));
    const got = done<{ lane: { key: string } | null }>(await run("get_task", { taskId: given.taskId }, ben));
    expect(got.lane?.key).toBe("sourcing");
  });

  it("names the lanes when a key is wrong", async () => {
    expect(JSON.stringify(await run("add_task", { title: "x", laneKey: "marketing" }, asha))).toContain("positioning, research, product, sourcing");
  });
});
