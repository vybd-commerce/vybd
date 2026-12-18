import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { db, schema, sql } from "@/db";
import {
  ACTION_CLASSES,
  ACTOR_KINDS,
  DEFAULT_MODES,
  MEMBER_ROLES,
  READ_ONLY_CLASSES,
  RUN_STATUSES,
  SURFACES,
  VERDICTS,
  VISIBILITIES,
  defineTool,
  estimateCredits,
  strictest,
  type Ctx,
} from "@/lib/contracts";
import { personCtx } from "@/lib/core/ctx";
import { withPersonCtx } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";

afterAll(async () => {
  await sql.end();
});

const getBrief = () =>
  defineTool({
    name: "get_brief",
    description: "Read the brand brief.",
    input: z.object({ fields: z.array(z.string()).optional() }),
    output: z.object({ version: z.number() }),
    actionClass: "read",
    scope: "brand:read",
    estCredits: 0,
    visibility: "brand",
    handler: async () => ({ version: 1 }),
  });

describe("defineTool", () => {
  it("derives readOnly from the action class and freezes the definition", () => {
    const t = getBrief();
    expect(t.readOnly).toBe(true);
    expect(Object.isFrozen(t)).toBe(true);
    const write = defineTool({ ...getBrief(), name: "update_brief", actionClass: "write_knowledge" });
    expect(write.readOnly).toBe(false);
  });

  it("rejects bad declarations at load time", () => {
    expect(() => defineTool({ ...getBrief(), name: "GetBrief" })).toThrow(/snake_case/);
    expect(() => defineTool({ ...getBrief(), name: "x" })).toThrow(/snake_case/);
    expect(() => defineTool({ ...getBrief(), description: "  " })).toThrow(/description/);
    expect(() => defineTool({ ...getBrief(), estCredits: -1 })).toThrow(/negative/);
  });

  it("types the handler from the zod schemas", () => {
    const t = getBrief();
    expectTypeOf(t.handler).parameter(0).toEqualTypeOf<{ fields?: string[] }>();
    expectTypeOf(t.handler).returns.resolves.toEqualTypeOf<{ version: number }>();
  });

  it("estimates credits from a number or a function of the input", () => {
    expect(estimateCredits(getBrief(), {})).toBe(0);
    const scan = defineTool({
      name: "competitive_scan",
      description: "Scan competitors.",
      input: z.object({ competitors: z.array(z.string()) }),
      output: z.object({ summary: z.string() }),
      actionClass: "instant_tool",
      scope: "brand:read",
      estCredits: (i) => 2 * i.competitors.length,
      visibility: "brand",
      handler: async () => ({ summary: "" }),
    });
    expect(estimateCredits(scan, { competitors: ["a", "b", "c"] })).toBe(6);
  });
});

describe("visibility", () => {
  it("takes the strictest input; nothing means brand", () => {
    expect(strictest(["shareable", "brand"])).toBe("brand");
    expect(strictest(["shareable", "restricted", "brand"])).toBe("restricted");
    expect(strictest(["private", "restricted"])).toBe("private");
    expect(strictest(["shareable"])).toBe("shareable");
    expect(strictest([])).toBe("brand");
  });
});

describe("policy defaults", () => {
  it("cover every action class: reads, drafts, instant tools, delegation and personal changes auto; every other write asks", () => {
    expect(Object.keys(DEFAULT_MODES).sort()).toEqual([...ACTION_CLASSES].sort());
    for (const c of ACTION_CLASSES) {
      const auto = [...READ_ONLY_CLASSES, "instant_tool", "delegate", "personal"].includes(c);
      expect([c, DEFAULT_MODES[c]]).toEqual([c, auto ? "auto" : "ask"]);
    }
  });
});

describe("contracts and database agree", () => {
  it("builds the database enums from the contract lists", () => {
    expect(schema.actionClass.enumValues).toEqual([...ACTION_CLASSES]);
    expect(schema.actorKind.enumValues).toEqual([...ACTOR_KINDS]);
    expect(schema.memberRole.enumValues).toEqual([...MEMBER_ROLES]);
    expect(schema.runStatus.enumValues).toEqual([...RUN_STATUSES]);
    expect(schema.surface.enumValues).toEqual([...SURFACES]);
    expect(schema.verdict.enumValues).toEqual([...VERDICTS]);
    expect(schema.visibility.enumValues).toEqual([...VISIBILITIES]);
  });
});

describe("Ctx", () => {
  it("a person's Ctx is frozen, untainted, at depth 0, with the person as principal and actor", () => {
    const ctx = personCtx({ brandId: "b", userId: "u", role: "admin", surface: "mcp", scopes: ["brand:read"] });
    expect(ctx).toEqual({
      brandId: "b",
      principalId: "u",
      role: "admin",
      actor: { kind: "person", id: "u" },
      surface: "mcp",
      scopes: ["brand:read"],
      depth: 0,
      tainted: false,
    });
    expect(Object.isFrozen(ctx)).toBe(true);
  });

  it("withPersonCtx gives services the member's real role", async () => {
    const [u] = await db.insert(schema.users).values({ email: `ctx-${randomUUID()}@test.dev` }).returning();
    const brand = await createBrand(u.id, { name: "Ctx test" });
    const ctx = await withPersonCtx({ brandId: brand.id, userId: u.id, surface: "web" }, async (_tx, c: Ctx) => c);
    expect(ctx.role).toBe("owner");
    expect(ctx.brandId).toBe(brand.id);
  });
});
