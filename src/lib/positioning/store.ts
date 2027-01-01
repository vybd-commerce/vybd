import "server-only";
import type { Tx } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { currentItemsTitled } from "@/lib/knowledge";
import { listCompetitors, shelfLifeOf } from "@/lib/research";
import { OPTIONS_TITLE } from "./template";

/** The facts that show how a competitor positions itself; its website and sales channels don't. */
const USEFUL_FIELDS = new Set(["positioning", "price", "product", "reviews"]);
const MAX_COMPETITORS = 8;
const MAX_FACTS = 8;

/** Earlier sets of options in the brand's knowledge (current ones only), for Claude to update instead of repeat. */
export const existingOptions = (tx: Tx, ctx: Pick<Ctx, "brandId" | "role">) => currentItemsTitled(tx, ctx, OPTIONS_TITLE);

/** What the brand already holds on its competitors, positioning facts first, with the source to cite again. */
export async function knownCompetitors(tx: Tx, brandId: string) {
  const all = await listCompetitors(tx, brandId, shelfLifeOf);
  return all.slice(0, MAX_COMPETITORS).map((c) => ({
    name: c.name,
    facts: c.facts
      .filter((f) => USEFUL_FIELDS.has(f.field))
      .sort((a, b) => Number(b.field === "positioning") - Number(a.field === "positioning"))
      .slice(0, MAX_FACTS)
      .map((f) => ({ field: f.field, claim: f.claim, quote: f.quote, url: f.sourceUrl, ...(f.outOfDate ? { outOfDate: true } : {}) })),
  }));
}
