import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { activityView, approvalsView, brainView, briefChangesFromForm, briefEditView, chatView, memberCtx, shellView, STALE_AFTER_DAYS } from "@/lib/surfaces";

/** P0-16: what the workspace pages read (src/lib/surfaces/web.ts). */

let brandId: string;
let otherBrandId: string;
let ownerId: string;
let memberId: string;
let outsiderId: string;
let agentId: string;

async function newUser(tag: string) {
  const [u] = await db.insert(schema.users).values({ email: `${tag}-${randomUUID()}@test.dev` }).returning();
  return u.id;
}
const inBrand = <T>(fn: Parameters<typeof withBrand<T>>[1]) => withBrand({ brandId, userId: ownerId }, fn);
const at = (s: number) => new Date(Date.UTC(2026, 11, 16, 10, 0, s));

/** A web conversation with one run that asked for a brief edit and waited, as the runtime writes it. */
async function chatThatWaited(firstMessage: string, decision: "pending" | "approved" | "rejected", expiresAt = new Date(Date.now() + 3_600_000)) {
  return inBrand(async (tx) => {
    const [c] = await tx.insert(schema.conversations).values({ brandId, agentId, surface: "web", startedBy: ownerId, createdAt: at(0) }).returning();
    const [r] = await tx
      .insert(schema.runs)
      .values({ brandId, agentId, conversationId: c.id, principalId: ownerId, surface: "web", status: decision === "pending" ? "waiting" : "done" })
      .returning();
    await tx.insert(schema.messages).values([
      { brandId, conversationId: c.id, role: "user", authorId: ownerId, content: firstMessage, createdAt: at(1) },
      { brandId, conversationId: c.id, role: "assistant", runId: r.id, content: "I'll put that in the brief.", createdAt: at(2) },
      { brandId, conversationId: c.id, role: "user", authorId: ownerId, content: "A later message", createdAt: at(5) },
    ]);
    const [a] = await tx
      .insert(schema.actions)
      .values({
        brandId,
        runId: r.id,
        principalId: ownerId,
        actorKind: "agent",
        actorId: agentId,
        surface: "web",
        tool: "update_brief",
        actionClass: "write_knowledge",
        input: { fields: { oneLiner: "Self-watering planters" } },
        idempotencyKey: randomUUID(),
        verdict: "ask",
        reasons: ["Changes to your brand's knowledge need approval by default"],
        status: decision === "approved" ? "executed" : decision === "rejected" ? "rejected" : "pending_approval",
        createdAt: at(3),
      })
      .returning();
    await tx.insert(schema.approvals).values({ brandId, actionId: a.id, decision, expiresAt, createdAt: at(3) });
    await tx.insert(schema.messages).values({ brandId, conversationId: c.id, role: "system", runId: r.id, content: "Waiting for approval: update_brief. I'll continue once it's decided.", createdAt: at(4) });
    return c.id;
  });
}

beforeAll(async () => {
  ownerId = await newUser("owner");
  memberId = await newUser("member");
  outsiderId = await newUser("outsider");
  brandId = (await createBrand(ownerId, { name: "Web Co" })).id;
  otherBrandId = (await createBrand(outsiderId, { name: "Elsewhere" })).id;
  await inBrand((tx) => tx.insert(schema.members).values({ brandId, userId: memberId, role: "member" }));
  agentId = (await inBrand((tx) => tx.select().from(schema.agents).where(eq(schema.agents.kind, "brand"))))[0].id;
});

afterAll(async () => {
  await sql.end();
});

describe("memberCtx", () => {
  it("gives members their role and refuses everyone else", async () => {
    expect((await memberCtx(ownerId, brandId))?.role).toBe("owner");
    expect((await memberCtx(memberId, brandId))?.role).toBe("member");
    expect(await memberCtx(outsiderId, brandId)).toBeNull();
    expect(await memberCtx(ownerId, otherBrandId)).toBeNull();
    expect(await memberCtx(ownerId, "not-a-uuid")).toBeNull();
  });
});

describe("shellView", () => {
  it("titles each chat by its first message", async () => {
    const id = await chatThatWaited("What's missing from our brief?", "approved");
    const owner = (await memberCtx(ownerId, brandId))!;
    const shell = await shellView(owner);
    expect(shell.chats.find((c) => c.id === id)?.title).toBe("What's missing from our brief?");
    expect(shell.brands.map((b) => b.id)).toEqual([brandId]);
  });
});

describe("chatView", () => {
  it("says how each wait for approval ended", async () => {
    const owner = (await memberCtx(ownerId, brandId))!;
    const note = async (id: string) => (await chatView(owner, id)).messages.find((m) => m.role === "system")?.approval;
    expect(await note(await chatThatWaited("a", "pending"))).toBe("pending");
    expect(await note(await chatThatWaited("b", "approved"))).toBe("approved");
    expect(await note(await chatThatWaited("c", "rejected"))).toBe("rejected");
    expect(await note(await chatThatWaited("d", "pending", new Date(Date.now() - 1000)))).toBe("expired");
  });

  it("doesn't open another person's conversation for a member, nor any for an outsider's brand", async () => {
    const id = await chatThatWaited("owner's chat", "approved");
    const member = (await memberCtx(memberId, brandId))!;
    const view = await chatView(member, id);
    expect(view.conversationId).toBeNull();
    expect(view.messages).toEqual([]);
  });
});

describe("approvalsView", () => {
  it("shows the field's current and proposed value, and the reason in plain words", async () => {
    await chatThatWaited("e", "pending");
    const owner = (await memberCtx(ownerId, brandId))!;
    const view = await approvalsView(owner);
    expect(view.canDecide).toBe(true);
    const card = view.items.at(-1)!;
    expect(card.changes).toEqual([{ key: "oneLiner", label: expect.any(String), from: null, to: "Self-watering planters" }]);
    expect(card.reasons.join(" ")).not.toMatch(/_/);
    expect((await approvalsView((await memberCtx(memberId, brandId))!)).canDecide).toBe(false);
  });
});

describe("activityView", () => {
  it("is for owners and admins, and holds only this brand's events", async () => {
    const owner = (await memberCtx(ownerId, brandId))!;
    const items = (await activityView(owner, { all: true }))!;
    expect(items.some((i) => i.event === "identity.brand.created")).toBe(true);
    expect(await activityView((await memberCtx(memberId, brandId))!)).toBeNull();

    const outsider = (await memberCtx(outsiderId, otherBrandId))!;
    const theirs = (await activityView(outsider, { all: true }))!;
    const ours = new Set(items.map((i) => i.id));
    expect(theirs.length).toBeGreaterThan(0);
    expect(theirs.some((i) => ours.has(i.id))).toBe(false);
  });
});

describe("briefChangesFromForm", () => {
  const current = [
    { key: "oneLiner" as const, list: false, value: "Calm candles" },
    { key: "customer" as const, list: false, value: "Renters\nwho read labels" },
    { key: "channels" as const, list: true, value: "Shopify store\nLocal boutiques" },
    { key: "goals" as const, list: false, value: "Wholesale" },
  ];
  const form = (o: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(o)) f.set(k, v);
    return f;
  };

  it("sends only what changed, treating CRLF line breaks and padding as unchanged", () => {
    expect(
      briefChangesFromForm(form({ oneLiner: "  Calm candles ", customer: "Renters\r\nwho read labels", channels: "Shopify store\r\n\r\nLocal boutiques\r\n", goals: "Wholesale" }), current),
    ).toEqual({});
  });

  it("sends whole lists, one item per line, and an empty field as a clear", () => {
    expect(briefChangesFromForm(form({ channels: "Shopify store\r\nLocal boutiques\r\n Etsy ", goals: "  " }), current)).toEqual({
      channels: ["Shopify store", "Local boutiques", "Etsy"],
      goals: "",
    });
  });
});

describe("briefEditView", () => {
  it("lets owners save directly and tells members their edits need approval", async () => {
    const owner = (await memberCtx(ownerId, brandId))!;
    const view = await briefEditView(owner);
    expect(view.appliesDirectly).toBe(true);
    expect(view.fields.find((f) => f.key === "channels")).toMatchObject({ list: true });
    expect(view.fields.find((f) => f.key === "oneLiner")).toMatchObject({ required: true, hint: expect.stringMatching(/what the brand sells/) });
    const [m] = await db.insert(schema.users).values({ email: `edit-member-${randomUUID()}@test.dev` }).returning();
    await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: m.id, role: "member" }));
    expect((await briefEditView((await memberCtx(m.id, brandId))!)).appliesDirectly).toBe(false);
  });
});

describe("brainView", () => {
  it("checks the brief without a model: usable, filled, stale, against the brand's rules, open questions", async () => {
    const [u] = await db.insert(schema.users).values({ email: `brain-${randomUUID()}@test.dev` }).returning();
    const id = (await createBrand(u.id, { name: "Brain Co" })).id;
    const owner = (await memberCtx(u.id, id))!;
    const labels = async (now?: Date) => (await brainView(owner, now)).checks.map((c) => [c.ok, c.label]);

    // A new brand: brief v1 is empty.
    const fresh = await brainView(owner);
    expect(fresh.checks[0]).toMatchObject({ ok: false, label: "Not usable yet", detail: expect.stringMatching(/One-liner, Customer, Positioning/) });
    expect(fresh.mcpUrl).toMatch(/\/api\/mcp$/);
    expect(fresh.recent).not.toBeNull();

    await withBrand({ brandId: id, userId: u.id }, async (tx) => {
      await tx.insert(schema.beliefs).values([
        { brandId: id, kind: "voice", text: "Warm and plain" },
        { brandId: id, kind: "rule", text: "Never sell under $30", check: { type: "price_floor", minCents: 3000 } },
      ]);
      await tx.insert(schema.briefVersions).values({
        brandId: id,
        version: 2,
        source: "user_edit",
        authorId: u.id,
        fields: { oneLiner: "Candles", customer: "Renters", positioning: "Clean wax", price: "$19", openQuestions: ["Which wick?", "Glass or tin?"] },
      });
    });
    const view = await brainView(owner);
    expect(view.beliefs).toEqual({ voice: ["Warm and plain"], values: [], rules: ["Never sell under $30"] });
    expect(view.brief).toMatchObject({ version: 2, source: "edited by hand" });
    expect(await labels()).toEqual([
      [true, "Usable"],
      [false, "5 of 11 brief fields filled"],
      [false, "The brief breaks a brand rule"],
      [false, "2 open questions"],
    ]);
    const later = new Date(Date.now() + (STALE_AFTER_DAYS + 1) * 86_400_000);
    expect(await labels(later)).toContainEqual([false, `Not changed in ${STALE_AFTER_DAYS + 1} days`]);
  });

  it("doesn't show members the activity log", async () => {
    const member = (await memberCtx(memberId, brandId))!;
    expect((await brainView(member)).recent).toBeNull();
    expect((await brainView(member)).canEditDirectly).toBe(false);
  });
});
