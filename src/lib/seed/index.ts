import "server-only";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Ctx, ToolRunner } from "@/lib/contracts";
import { createBillingService } from "@/lib/billing";
import { createFakeConnectors, type FakeConnectors } from "@/lib/connectors";
import { personCtx, withBrand } from "@/lib/core";
import { createBrand } from "@/lib/identity";
import { createFakeKnowledge, createItem, type FakeKnowledge } from "@/lib/knowledge";
import { createFakeOnboarding } from "@/lib/onboarding";
import { createFakeJobs, type FakeJobs } from "@/lib/tools";
import { createFakeWorkBridge, type FakeWorkBridge } from "@/lib/work-bridge";
import { CREDITS_PER_SEAT, ROOTWELL_BELIEFS, ROOTWELL_BRIEF, ROOTWELL_NAME, ROOTWELL_SOURCES, ROOTWELL_TEAM, rootwellKnowledge, type TeamKey } from "./rootwell";

export {
  CREDITS_PER_SEAT,
  ROOTWELL_BELIEFS,
  ROOTWELL_BRIEF,
  ROOTWELL_NAME,
  ROOTWELL_SOURCES,
  ROOTWELL_TEAM,
  rootwellKnowledge,
  type TeamKey,
} from "./rootwell";

export interface Rootwell {
  brandId: string;
  userIds: Record<TeamKey, string>;
  /** A web Ctx for each teammate. */
  ctx: Record<TeamKey, Ctx>;
}

/**
 * Writes Rootwell to the database: three users, the brand with its agent, the team, brief version 2, beliefs
 * with two hard rules, the team's shared knowledge items (private notes are M4 memory: fakes only), and each
 * seat's monthly credits.
 * `emailTag` keeps emails unique when tests seed more than once (maya+<tag>@rootwell.test).
 */
export async function seedRootwell(opts: { emailTag?: string } = {}): Promise<Rootwell> {
  const email = (local: string) => `${local}${opts.emailTag ? `+${opts.emailTag}` : ""}@rootwell.test`;
  const keys = Object.keys(ROOTWELL_TEAM) as TeamKey[];
  const userIds = {} as Record<TeamKey, string>;
  for (const k of keys) {
    // Reuses a user who already signed in with this email, so seeding never fails on an old account.
    const [u] = await db
      .insert(schema.users)
      .values({ name: ROOTWELL_TEAM[k].name, email: email(ROOTWELL_TEAM[k].emailLocal), emailVerified: new Date() })
      .onConflictDoUpdate({ target: schema.users.email, set: { name: ROOTWELL_TEAM[k].name } })
      .returning();
    userIds[k] = u.id;
  }

  const { id: brandId } = await createBrand(userIds.owner, { name: ROOTWELL_NAME });
  await withBrand({ brandId, userId: userIds.owner }, async (tx) => {
    await tx.update(schema.brands).set({ stage: "sell" }).where(eq(schema.brands.id, brandId));
    await tx
      .update(schema.members)
      .set({ jobTitle: ROOTWELL_TEAM.owner.jobTitle })
      .where(eq(schema.members.userId, userIds.owner));
    await tx.insert(schema.members).values([
      { brandId, userId: userIds.marketer, role: ROOTWELL_TEAM.marketer.role, jobTitle: ROOTWELL_TEAM.marketer.jobTitle },
      { brandId, userId: userIds.ops, role: ROOTWELL_TEAM.ops.role, jobTitle: ROOTWELL_TEAM.ops.jobTitle },
    ]);
    await tx.insert(schema.briefVersions).values({ brandId, version: 2, fields: ROOTWELL_BRIEF, source: "user_edit", authorId: userIds.owner });
    await tx.insert(schema.beliefs).values(ROOTWELL_BELIEFS.map((b) => ({ brandId, createdBy: userIds.owner, ...b })));
    for (const k of rootwellKnowledge(userIds.owner, userIds.marketer)) {
      if (k.visibility === "private") continue;
      await createItem(tx, { brandId, principalId: userIds.owner }, {
        title: k.title,
        text: k.text,
        kind: k.source === "note" ? "note" : "document",
        trust: k.trust,
        visibility: k.visibility,
        origin: k.origin ?? null,
      });
    }
  });

  const ctx = Object.fromEntries(keys.map((k) => [k, personCtx({ brandId, userId: userIds[k], role: ROOTWELL_TEAM[k].role, surface: "web" })])) as Record<TeamKey, Ctx>;
  const billing = createBillingService();
  for (const k of keys) await billing.grant(ctx.owner, CREDITS_PER_SEAT, `Monthly credits: ${ROOTWELL_TEAM[k].name}'s seat`);
  return { brandId, userIds, ctx };
}

export interface RootwellFakes {
  knowledge: FakeKnowledge;
  connectors: FakeConnectors;
  jobs: FakeJobs;
  workBridge: FakeWorkBridge;
  onboarding: ReturnType<typeof createFakeOnboarding>;
}

/**
 * The Phase 0 fakes for M2, M5, M6, M8 and M10, loaded with Rootwell's data: reviewed knowledge at every
 * visibility level, Google Drive connected (not yet synced), Shopify's records ready for when it connects.
 * M9 billing is real (createBillingService). Pass the runner from @/lib/system, or one a test builds.
 */
export async function rootwellFakes(seed: Rootwell, deps: { runner: ToolRunner; webhookSecret?: string }): Promise<RootwellFakes> {
  const knowledge = createFakeKnowledge();
  knowledge.load(seed.brandId, rootwellKnowledge(seed.userIds.owner, seed.userIds.marketer));
  const connectors = createFakeConnectors({ knowledge });
  await connectors.connect("google_drive", seed.ctx.owner, ROOTWELL_SOURCES.google_drive);
  return {
    knowledge,
    connectors,
    jobs: createFakeJobs(),
    workBridge: createFakeWorkBridge({ knowledge, secret: deps.webhookSecret ?? "rootwell-test-secret" }),
    onboarding: createFakeOnboarding({ knowledge, connectors, runner: deps.runner }),
  };
}
