import Link from "next/link";
import { notFound } from "next/navigation";
import { chatEnabled } from "@/lib/core";
import { BriefValue, ScrollToEnd } from "@/components/workspace/chat-bits";
import { Composer } from "@/components/workspace/composer";
import { AgentAvatar } from "@/components/wordmark";
import { requirePrincipal } from "@/lib/session";
import { chatView, memberCtx, type ApprovalOutcome, type ChatMessage, type RunState } from "@/lib/surfaces";

const SUGGESTIONS = ["What's missing from our brief?", "Our one-liner is: Self-watering planters for renters", "Summarise our brand in two sentences"];

export default async function ChatPage({ params, searchParams }: PageProps<"/brands/[brandId]/chat">) {
  if (!chatEnabled()) notFound();
  const { brandId } = await params;
  const { c } = await searchParams;
  const { userId } = await requirePrincipal(`/brands/${brandId}/chat`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await chatView(ctx, typeof c === "string" ? c : null);
  const busy = view.runState === "queued" || view.runState === "running";

  return (
    <div className="flex min-h-0 flex-1">
      <section className="flex min-w-0 flex-1 flex-col" aria-label="Chat">
        <div className="min-h-0 flex-1 overflow-y-auto">
          <details className="border-b border-line px-4 py-3 lg:hidden">
            <summary className="cursor-pointer text-[13px] font-medium text-ink-2">
              Brand brief · v{view.brief.version}
              {view.brief.missing.length > 0 && <span className="text-ink-3"> · {view.brief.missing.length} to fill</span>}
            </summary>
            <BriefFields brief={view.brief} />
          </details>

          {view.messages.length === 0 ? (
            <EmptyChat />
          ) : (
            <ol className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-4 py-8 md:px-6" aria-live="polite">
              {view.messages.map((m) => (
                <Message key={m.id} m={m} brandId={brandId} />
              ))}
              <RunIndicator state={view.runState} />
            </ol>
          )}
          <ScrollToEnd count={view.messages.length + (busy ? 1 : 0)} />
        </div>
        {view.agentId && (
          <Composer
            brandId={brandId}
            agentId={view.agentId}
            conversationId={view.conversationId}
            busy={busy}
            suggestions={view.messages.length === 0 ? SUGGESTIONS : []}
          />
        )}
      </section>

      <aside className="hidden w-[300px] shrink-0 overflow-y-auto border-l border-line bg-bg px-5 py-6 lg:block" aria-label="Brand brief">
        <div className="flex items-baseline justify-between">
          <h2 className="font-display text-[22px] leading-tight text-ink">Brand brief</h2>
          <span className="font-mono text-[12px] text-ink-3">
            v{view.brief.version} ·{" "}
            <Link href={`/brands/${brandId}/brief`} className="font-sans text-ink-2 underline decoration-line underline-offset-2 hover:text-ink">
              Edit
            </Link>
          </span>
        </div>
        <p className="mt-1 text-[13px] text-ink-2">
          {view.brief.missing.length === 0 ? "Usable: your agent has what it needs." : "Fill it in yourself, or with your agent. Its edits wait for your approval."}
        </p>
        <BriefFields brief={view.brief} />
      </aside>
    </div>
  );
}

type Brief = Awaited<ReturnType<typeof chatView>>["brief"];

function BriefFields({ brief }: { brief: Brief }) {
  return (
    <dl className="mt-5 space-y-4">
      {brief.fields.map((f) => (
        <div key={f.key}>
          <dt className="flex items-center gap-1.5 text-[12px] font-medium text-ink-3">
            {f.label}
            {brief.missing.includes(f.key) && <span className="rounded-full bg-subtle px-1.5 text-[11px] font-normal">needed</span>}
          </dt>
          <BriefValue value={f.value} />
        </div>
      ))}
    </dl>
  );
}

function EmptyChat() {
  return (
    <div className="arrive mx-auto flex w-full max-w-[720px] flex-col px-4 pb-6 pt-[12vh] md:px-6">
      <AgentAvatar />
      <h1 className="mt-5 font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink md:text-[40px]">What are we working on today?</h1>
      <p className="mt-3 max-w-[480px] text-[15px] text-ink-2">
        Your brand agent knows your brief. It reads freely, and asks before it changes anything about your brand.
      </p>
    </div>
  );
}

function Message({ m, brandId }: { m: ChatMessage; brandId: string }) {
  if (m.role === "user") {
    return (
      <li className="arrive flex justify-end">
        <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-subtle px-4 py-2.5 text-[15px] leading-6 text-body">{m.content}</p>
      </li>
    );
  }
  if (m.role === "assistant") {
    return (
      <li className="arrive flex gap-3">
        <AgentAvatar />
        <p className="min-w-0 flex-1 whitespace-pre-wrap pt-0.5 text-[15px] leading-6 text-body">{m.content}</p>
      </li>
    );
  }
  if (m.approval && m.approval !== "pending") {
    const said: Record<Exclude<ApprovalOutcome, "pending">, [string, string]> = {
      approved: ["Approved.", "The change was made."],
      rejected: ["Rejected.", "Nothing was changed."],
      expired: ["Expired.", "No one decided within 72 hours, so nothing was changed."],
      mixed: ["Decided.", "Some requests were approved and others weren’t."],
    };
    const [head, rest] = said[m.approval];
    return (
      <li className="arrive ml-[38px] rounded-xl border border-line px-4 py-3 text-[14px]">
        <span className="font-medium text-ink">{head}</span> <span className="text-ink-2">{rest}</span>
      </li>
    );
  }
  if (m.approval === "pending") {
    return (
      <li className="arrive ml-[38px] flex flex-col gap-2 rounded-xl border border-line bg-accent-soft px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-[14px] text-ink">
          <span className="font-medium">Waiting for your approval.</span> <span className="text-ink-2">Nothing has changed yet.</span>
        </p>
        <Link
          href={`/brands/${brandId}/approvals`}
          className="press shrink-0 self-start rounded-full bg-ink px-3.5 py-1.5 text-[13px] font-medium text-bg hover:bg-[#25324d] hover:text-bg sm:self-auto"
        >
          Review request
        </Link>
      </li>
    );
  }
  return <li className="arrive text-center text-[13px] text-ink-3">{m.content}</li>;
}

function RunIndicator({ state }: { state: RunState }) {
  if (state === "queued" || state === "running") {
    return (
      <li className="arrive flex items-center gap-3" aria-label="Your agent is working">
        <AgentAvatar />
        <span className="streaming-caret text-[14px] text-ink-3">{state === "queued" ? "Starting" : "Working"}</span>
      </li>
    );
  }
  if (state === "failed") {
    return <li className="ml-[38px] rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">Something went wrong on this one. Try sending it again.</li>;
  }
  return null;
}
