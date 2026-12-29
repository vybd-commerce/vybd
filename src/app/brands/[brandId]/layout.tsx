import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { signOutAction } from "@/app/actions";
import { LiveProvider, LiveStatus } from "@/components/workspace/live";
import { NavLink } from "@/components/workspace/nav";
import { PersonAvatar, Wordmark } from "@/components/wordmark";
import { requirePrincipal } from "@/lib/session";
import { memberCtx, shellView, type Shell } from "@/lib/surfaces";

export default async function BrandLayout({ children, params }: LayoutProps<"/brands/[brandId]">) {
  const { brandId } = await params;
  const { userId } = await requirePrincipal(`/brands/${brandId}`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const shell = await shellView(ctx);

  return (
    <LiveProvider brandId={brandId}>
    <div className="flex h-full min-h-0">
      <aside className="hidden w-[248px] shrink-0 flex-col border-r border-line bg-sidebar md:flex" aria-label="Workspace">
        <div className="px-4 pb-2 pt-5">
          <Wordmark className="text-[20px]" />
        </div>
        <BrandSwitcher shell={shell} />
        <Suspense>
          <MainNav shell={shell} />
        </Suspense>
        {shell.chatEnabled ? (
          <Suspense>
            <RecentChats shell={shell} />
          </Suspense>
        ) : (
          <div className="flex-1" />
        )}
        <div className="mt-auto border-t border-line px-4 py-3">
          <LiveStatus />
          <div className="mt-3 flex items-center gap-2">
            <PersonAvatar name={shell.me.name || shell.me.email} size={26} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium text-ink">{shell.me.name || shell.me.email}</p>
              <p className="text-[12px] capitalize text-ink-3">{shell.me.role}</p>
            </div>
            <Link href="/settings" className="press rounded-md px-2 py-1 text-[12px] text-ink-2 hover:bg-selected hover:text-ink">Settings</Link>
            <form action={signOutAction}>
              <button className="press rounded-md px-2 py-1 text-[12px] text-ink-2 hover:bg-selected hover:text-ink">Sign out</button>
            </form>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="border-b border-line bg-sidebar md:hidden">
          <div className="flex items-center justify-between gap-3 px-4 pt-3">
            <Link href="/" className="flex min-w-0 items-center gap-2">
              <Wordmark className="text-[18px]" />
              <span className="truncate text-[13px] text-ink-2">· {shell.brand.name}</span>
            </Link>
            <LiveStatus />
          </div>
          <Suspense>
            <MobileNav shell={shell} />
          </Suspense>
        </header>
        <main className="flex min-h-0 flex-1 flex-col">{children}</main>
      </div>
    </div>
    </LiveProvider>
  );
}

function BrandSwitcher({ shell }: { shell: Shell }) {
  return (
    <details className="group relative mx-2 mb-3">
      <summary className="press flex cursor-pointer list-none items-center gap-2 rounded-lg px-2 py-2 hover:bg-selected [&::-webkit-details-marker]:hidden">
        <span aria-hidden className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-ink text-[12px] font-semibold text-bg">
          {shell.brand.name.trim()[0]?.toUpperCase()}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium text-ink">{shell.brand.name}</span>
        <svg aria-hidden viewBox="0 0 16 16" className="h-3.5 w-3.5 text-ink-3 transition-transform group-open:rotate-180" fill="none" stroke="currentColor" strokeWidth="1.6">
          <path d="m4 6 4 4 4-4" />
        </svg>
        <span className="sr-only">Switch brand</span>
      </summary>
      <div className="arrive absolute inset-x-0 top-full z-10 mt-1 rounded-lg border border-line bg-bg p-1 shadow-[0_8px_24px_rgb(15_27_51/0.12)]">
        {shell.brands.map((b) => (
          <Link
            key={b.id}
            href={`/brands/${b.id}`}
            aria-current={b.id === shell.brand.id ? "true" : undefined}
            className="block truncate rounded-md px-2 py-1.5 text-[13px] hover:bg-subtle aria-[current]:font-medium aria-[current]:text-ink"
          >
            {b.name}
          </Link>
        ))}
        <Link href="/brands/new" className="mt-1 block rounded-md border-t border-line px-2 py-1.5 text-[13px] text-ink-2 hover:bg-subtle">
          + New brand
        </Link>
      </div>
    </details>
  );
}

function navItems(shell: Shell) {
  const base = `/brands/${shell.brand.id}`;
  return [
    { href: base, label: "Brain", exact: true, count: 0 },
    { href: `${base}/brief`, label: "Brief", exact: false, count: 0 },
    { href: `${base}/knowledge`, label: "Knowledge", exact: false, count: 0 },
    { href: `${base}/beliefs`, label: "Beliefs", exact: false, count: 0 },
    { href: `${base}/products`, label: "Products", exact: false, count: 0 },
    { href: `${base}/competitors`, label: "Competitors", exact: false, count: shell.toReview, countLabel: "waiting for your second look" },
    ...(shell.canSeeSuppliers ? [{ href: `${base}/suppliers`, label: "Suppliers", exact: false, count: 0 }] : []),
    ...(shell.chatEnabled ? [{ href: `${base}/chat`, label: "Chat", exact: true, count: 0 }] : []),
    { href: `${base}/approvals`, label: "Approvals", exact: false, count: shell.pendingCount },
    { href: `${base}/tasks`, label: "Tasks", exact: false, count: shell.openTasks, countLabel: "open" },
    { href: `${base}/jobs`, label: "Jobs", exact: false, count: 0 },
    { href: `${base}/ideas`, label: "Ideas", exact: false, count: 0 },
    { href: `${base}/copy`, label: "Copy", exact: false, count: 0 },
    { href: `${base}/prices`, label: "Prices", exact: false, count: 0 },
    { href: `${base}/interviews`, label: "Interviews", exact: false, count: 0 },
    { href: `${base}/personas`, label: "Personas", exact: false, count: 0 },
    { href: `${base}/memory`, label: "My memory", exact: false, count: 0 },
    ...(shell.canSeeActivity ? [{ href: `${base}/activity`, label: "Activity", exact: false, count: 0 }] : []),
    { href: `${base}/team`, label: "Team", exact: false, count: 0 },
  ];
}

function Count({ n, label = "waiting" }: { n: number; label?: string }) {
  if (!n) return null;
  return (
    <span className="ml-auto min-w-5 rounded-full bg-accent px-1.5 text-center text-[11px] font-semibold leading-5 text-accent-ink" aria-label={`${n} ${label}`}>
      {n}
    </span>
  );
}

function MainNav({ shell }: { shell: Shell }) {
  return (
    <nav className="px-2" aria-label="Main">
      {navItems(shell).map((i) => (
        <NavLink key={i.href} href={i.href} exact={i.exact} className="press flex items-center gap-2 rounded-lg px-2 py-1.5 text-ink-2 hover:bg-selected hover:text-ink">
          {i.label}
          <Count n={i.count} label={"countLabel" in i ? i.countLabel : undefined} />
        </NavLink>
      ))}
    </nav>
  );
}

function MobileNav({ shell }: { shell: Shell }) {
  return (
    // Six tabs don't fit a phone: the row swipes sideways (a tab cut off at the edge shows there's more), and the
    // active tab is scrolled into view. No scrollbar, and no fade mask: Chrome stopped drawing the row with one.
    <nav className="no-scrollbar flex gap-1 overflow-x-auto px-3 pt-2" aria-label="Main">
      {navItems(shell).map((i) => (
        <NavLink
          key={i.href}
          href={i.href}
          exact={i.exact}
          className="flex shrink-0 items-center gap-1.5 border-b-2 border-transparent px-2 pb-2 text-ink-2"
          activeClassName="border-ink! text-ink font-medium"
          reveal
        >
          {i.label}
          <Count n={i.count} label={"countLabel" in i ? i.countLabel : undefined} />
        </NavLink>
      ))}
    </nav>
  );
}

function RecentChats({ shell }: { shell: Shell }) {
  const base = `/brands/${shell.brand.id}/chat`;
  return (
    <div className="mt-5 min-h-0 flex-1 overflow-y-auto px-2">
      <div className="flex items-center justify-between px-2 pb-1">
        <h2 className="text-[12px] font-medium text-ink-3">Chats</h2>
        <NavLink
          href={base}
          exact
          conversation={null}
          className="press rounded-md px-1.5 text-[12px] text-ink-2 hover:bg-selected hover:text-ink"
          activeClassName="text-ink"
        >
          + New
        </NavLink>
      </div>
      {shell.chats.length === 0 ? (
        <p className="px-2 py-1 text-[13px] text-ink-3">No chats yet.</p>
      ) : (
        shell.chats.map((c) => (
          <NavLink
            key={c.id}
            href={`${base}?c=${c.id}`}
            exact
            conversation={c.id}
            className="press block truncate rounded-lg px-2 py-1.5 text-[13px] text-ink-2 hover:bg-selected hover:text-ink"
          >
            {c.title}
          </NavLink>
        ))
      )}
    </div>
  );
}
