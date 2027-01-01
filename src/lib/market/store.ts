import "server-only";
import type { Tx } from "@/db";
import type { Ctx } from "@/lib/contracts";
import { currentItemsTitled } from "@/lib/knowledge";
import { SNAPSHOT_PREFIX } from "./template";

/** Earlier market snapshots in the brand's knowledge (current ones only), for Claude to update instead of repeat. */
export const existingSnapshots = (tx: Tx, ctx: Pick<Ctx, "brandId" | "role">) => currentItemsTitled(tx, ctx, SNAPSHOT_PREFIX);
