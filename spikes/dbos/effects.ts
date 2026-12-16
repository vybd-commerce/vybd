import postgres from "postgres";

/**
 * Side effects the spike workflows perform, recorded in spike.effects so the runner can count them.
 * `once` effects carry a unique key (like an Action's idempotency key): a repeated step can't apply them twice.
 */
const sql = postgres(process.env.SPIKE_APP_URL!, { max: 2, onnotice: () => {} });

export async function record(workflowId: string, kind: string, opts: { once?: boolean } = {}) {
  if (opts.once) {
    await sql`insert into spike.effects (workflow_id, kind, once_key) values (${workflowId}, ${kind}, ${workflowId + ":" + kind})
              on conflict (once_key) do nothing`;
  } else {
    await sql`insert into spike.effects (workflow_id, kind) values (${workflowId}, ${kind})`;
  }
}

export async function has(workflowId: string, kind: string) {
  const [r] = await sql`select 1 from spike.effects where workflow_id = ${workflowId} and kind = ${kind} limit 1`;
  return Boolean(r);
}
