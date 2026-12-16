// Seeds Rootwell into the dev database (`pnpm db:seed`). Safe to run twice: it stops if Rootwell is already there.
// Sign in as any teammate with the printed email; the sign-in link appears in the `pnpm dev` log.
import { eq } from "drizzle-orm";
import { db, schema, sql } from "@/db";
import { withUser } from "@/lib/core";
import { ROOTWELL_TEAM, seedRootwell } from "@/lib/seed";

// Seeded means the ops lead is already in a brand (the seed is the only thing that adds them).
const opsEmail = `${ROOTWELL_TEAM.ops.emailLocal}@rootwell.test`;
const [ops] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, opsEmail));
// Memberships are under row-level security: read them as that user.
const [existing] = ops ? await withUser(ops.id, (tx) => tx.select({ brandId: schema.members.brandId }).from(schema.members).where(eq(schema.members.userId, ops.id))) : [];
if (existing) {
  console.log(`Rootwell is already seeded: /brands/${existing.brandId}. Run \`pnpm db:reset\` first to start over.`);
} else {
  const seed = await seedRootwell();
  console.log(`Seeded Rootwell: /brands/${seed.brandId}`);
  for (const t of Object.values(ROOTWELL_TEAM)) console.log(`  ${t.name.padEnd(12)} ${t.role.padEnd(7)} ${t.emailLocal}@rootwell.test`);
}
await sql.end();
