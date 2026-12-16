import { clock, describe } from "@/components/workspace/format";
import { AgentAvatar, PersonAvatar } from "@/components/wordmark";
import type { ActivityItem } from "@/lib/surfaces";

/** One line of the activity log: who, for whom, what, when. */
export function ActivityRow({ i }: { i: ActivityItem }) {
  return (
    <li className="arrive flex items-start gap-3 py-3">
      <ActorAvatar a={i} />
      <p className="min-w-0 flex-1 pt-0.5 text-[14px] leading-6 text-body">
        <span className="font-medium text-ink">{i.actor.name}</span>
        {i.actor.forName && <span className="text-ink-3"> for {i.actor.forName}</span>} {describe(i)}
      </p>
      <time dateTime={i.at.toISOString()} className="shrink-0 pt-1 font-mono text-[12px] text-ink-3">
        {clock(i.at)}
      </time>
    </li>
  );
}

function ActorAvatar({ a }: { a: ActivityItem }) {
  if (a.actor.kind === "person") return <PersonAvatar name={a.actor.name} size={26} />;
  if (a.actor.kind === "agent") return <AgentAvatar />;
  return (
    <span aria-hidden className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full border border-line bg-bg font-mono text-[10px] text-ink-2">
      {a.actor.kind === "claude" ? "MCP" : "V"}
    </span>
  );
}
