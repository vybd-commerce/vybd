import Link from "next/link";
import { Wordmark } from "@/components/wordmark";
import { CopyButton } from "@/components/workspace/copy-button";
import { listBrands, listConnectedAgents } from "@/lib/identity";
import { requirePrincipal } from "@/lib/session";
import { connectInfo } from "@/lib/surfaces";

export const metadata = { title: "Connect your AI · Vybd" };

/** Where people land after joining: one button to put Vybd in the AI they already use, and what to say first. */
export default async function ConnectPage({ searchParams }: PageProps<"/connect">) {
  const { joined } = await searchParams;
  const { userId } = await requirePrincipal(typeof joined === "string" ? `/connect?joined=${encodeURIComponent(joined)}` : "/connect");
  const [brands, agents] = await Promise.all([listBrands(userId), listConnectedAgents(userId)]);
  const brand = brands.find((b) => b.id === joined) ?? brands[0];
  const info = connectInfo();
  const say = brand ? `Show me ${brand.name} on Vybd, and what we should do next.` : "I have an idea for a product. Help me shape it with Vybd.";

  return (
    <main className="h-full overflow-y-auto px-4 py-12">
      <div className="mx-auto w-full max-w-[560px]">
        <Wordmark />
        <h1 className="mt-10 font-display text-[30px] leading-[1.15] tracking-[-0.015em]">
          {joined && brand ? `You’re in. Now bring your AI to ${brand.name}` : "Use Vybd inside your AI"}
        </h1>
        <p className="mt-2 text-ink-2">You work in Claude or ChatGPT as usual. Your brand shows up there, and everyone on the team sees the same one.</p>

        {agents.length > 0 && (
          <p role="status" className="mt-6 rounded-lg bg-accent-soft px-3 py-2 text-[14px] text-ink">
            <span aria-hidden>✓ </span>Connected: {agents.map((a) => a.name).join(", ")}
          </p>
        )}

        <section className="mt-6 rounded-2xl border border-line p-5" aria-labelledby="claude-h">
          <h2 id="claude-h" className="text-[16px] font-semibold text-ink">Claude</h2>
          <p className="mt-1 text-[14px] text-ink-2">Claude opens with everything filled in. Click Add, then Connect, then Allow.</p>
          <a href={info.claude} target="_blank" rel="noreferrer" className="press mt-4 inline-flex h-11 items-center rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover">
            Add to Claude
          </a>
          <p className="mt-3 text-[13px] text-ink-3">On a Claude Team or Enterprise plan, an Owner has to add it for the organization first.</p>
        </section>

        <section className="mt-4 rounded-2xl border border-line p-5" aria-labelledby="chatgpt-h">
          <h2 id="chatgpt-h" className="text-[16px] font-semibold text-ink">ChatGPT</h2>
          <p className="mt-1 text-[14px] text-ink-2">
            In ChatGPT on the web, open Settings, turn on developer mode, and create a new app or connector. Paste this address, choose OAuth, and sign in. Some plans don&rsquo;t allow it.
          </p>
          <Copyable value={info.url} />
        </section>

        <details className="mt-4 rounded-2xl border border-line p-5">
          <summary className="cursor-pointer text-[15px] font-medium text-ink">Claude Code, Codex, Cursor and others</summary>
          <ul className="mt-4 space-y-4">
            {info.commands.map((c) => (
              <li key={c.name}>
                <h3 className="text-[14px] font-medium text-ink">{c.name}</h3>
                <Copyable value={c.command} />
                <p className="mt-1 text-[13px] text-ink-3">{c.then}</p>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-[13px] text-ink-3">Any other app that supports MCP can use the address above.</p>
        </details>

        <section className="mt-8" aria-labelledby="say-h">
          <h2 id="say-h" className="text-[16px] font-semibold text-ink">Then say this</h2>
          <Copyable value={say} />
        </section>

        <p className="mt-8 flex flex-wrap gap-x-5 gap-y-2 text-[14px]">
          {agents.length === 0 && (
            <a href="" className="font-medium text-ink underline underline-offset-2">I&rsquo;ve added it, check again</a>
          )}
          <Link href={brand ? `/brands/${brand.id}` : "/brands/new"} className="text-ink-2 underline underline-offset-2 hover:text-ink">
            {brand ? `Open ${brand.name} on the web` : "Create a brand on the web"}
          </Link>
        </p>
      </div>
    </main>
  );
}

function Copyable({ value }: { value: string }) {
  return (
    <div className="mt-3 flex items-center gap-2 rounded-lg bg-subtle px-3 py-2">
      <code className="min-w-0 flex-1 font-mono text-[12px] text-ink [overflow-wrap:anywhere]">{value}</code>
      <CopyButton value={value} />
    </div>
  );
}
