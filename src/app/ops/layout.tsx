import Link from "next/link";
import { notFound } from "next/navigation";
import { Wordmark } from "@/components/wordmark";
import { requirePrincipal } from "@/lib/session";

/** The console for Vybd staff. Jobs join the waitlist here once they're ported. */
export default async function OpsLayout({ children }: LayoutProps<"/ops">) {
  const { role } = await requirePrincipal("/ops/waitlist");
  if (role !== "operator") notFound();
  return (
    <div className="min-h-full">
      <header className="flex h-14 items-center gap-3 border-b border-line px-4 md:px-6">
        <Wordmark />
        <span className="text-[13px] text-ink-2">ops</span>
        <Link href="/" className="ml-auto text-[13px] text-ink-2 hover:text-ink">
          Back to app
        </Link>
      </header>
      <main className="mx-auto max-w-[1080px] px-4 py-6 md:px-6">{children}</main>
    </div>
  );
}
