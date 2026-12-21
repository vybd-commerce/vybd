import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import { personCtx } from "@/lib/core/ctx";
import { withBrand } from "@/lib/core/tenant";
import { approveWaitlist, canSignIn, createBrand, createInvite, hashInviteToken, inviteTokenIn, joinWaitlist, listWaitlist } from "@/lib/identity";

const tag = randomUUID().slice(0, 8);

afterEach(() => {
  delete process.env.BETA_ALLOWLIST;
  delete process.env.OPERATOR_EMAILS;
  delete process.env.BETA_GATE;
});

afterAll(async () => {
  await sql.end();
});

describe("without the database", () => {
  it("finds an invite token only in an invite path", () => {
    const token = "a".repeat(43);
    expect(inviteTokenIn(`/invite/${token}`)).toBe(token);
    expect(inviteTokenIn(`/invite/${token}?x=1`)).toBe(token);
    for (const path of ["/", "/invite/short", `/invite/${token}/more`, `/brands/invite/${token}`]) expect(inviteTokenIn(path)).toBeNull();
  });

  it("lets in allowlisted emails and domains, and operators, whatever the case", async () => {
    process.env.BETA_ALLOWLIST = "Ana@Example.com, @friends.dev";
    process.env.OPERATOR_EMAILS = "Op@vybd.test";
    for (const email of ["ana@example.com", "anyone@FRIENDS.dev", "op@vybd.test"]) expect(await canSignIn(email)).toBe(true);
  });

  it("is open to everyone with BETA_GATE=off", async () => {
    process.env.BETA_GATE = "off";
    expect(await canSignIn(`stranger-${tag}@example.com`)).toBe(true);
  });

  it("keeps the waitlist to operators", async () => {
    const person = { userId: "x", role: "user" as const };
    await expect(listWaitlist(person, { pending: true })).rejects.toThrow("Operators only");
    await expect(approveWaitlist(person, "a@b.co")).rejects.toThrow("Operators only");
  });
});

describe("with accounts", () => {
  let ownerId: string;
  let operatorId: string;

  beforeAll(async () => {
    const [owner, op] = await db
      .insert(schema.users)
      .values([{ email: `owner-${tag}@test.dev` }, { email: `op-${tag}@test.dev`, role: "operator" }])
      .returning();
    ownerId = owner.id;
    operatorId = op.id;
  });

  it("lets in existing accounts and refuses strangers", async () => {
    expect(await canSignIn(`OWNER-${tag}@test.dev`)).toBe(true);
    expect(await canSignIn(`stranger-${tag}@test.dev`)).toBe(false);
  });

  it("holds waitlisted people until an operator approves them", async () => {
    const email = `wait-${tag}@test.dev`;
    await joinWaitlist(email, "Wait");
    await joinWaitlist(email, "Wait");
    expect(await canSignIn(email)).toBe(false);
    await approveWaitlist({ userId: operatorId, role: "operator" }, email);
    expect(await canSignIn(email)).toBe(true);
  });

  it("lets in the person an open invite was sent to, and nobody else with the link", async () => {
    const brand = await createBrand(ownerId, { name: `Beta ${tag}` });
    const scope = { brandId: brand.id, userId: ownerId };
    const email = `invitee-${tag}@test.dev`;
    const { token } = await withBrand(scope, (tx, role) => createInvite(tx, personCtx({ ...scope, role, surface: "web" }), { email, role: "member" }));

    expect(await canSignIn(email, token)).toBe(true);
    expect(await canSignIn(email)).toBe(false);
    expect(await canSignIn(email, "nope")).toBe(false);
    expect(await canSignIn(`other-${tag}@test.dev`, token)).toBe(false);

    await withBrand(scope, (tx) => tx.update(schema.invites).set({ revokedAt: new Date() }).where(eq(schema.invites.tokenHash, hashInviteToken(token))));
    expect(await canSignIn(email, token)).toBe(false);
  });
});
