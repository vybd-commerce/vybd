"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";

interface NavLinkProps {
  href: string;
  children: ReactNode;
  /** Active only on this exact path (the chat page), not on its sub-pages. */
  exact?: boolean;
  /** For chat links: the conversation this link opens (null for a new chat). */
  conversation?: string | null;
  className?: string;
  activeClassName?: string;
  /** Scroll into view when active (the phone tab bar, where the active tab can be off-screen). */
  reveal?: boolean;
}

export function NavLink({ href, children, exact, conversation, className = "", activeClassName = "bg-selected text-ink", reveal }: NavLinkProps) {
  const ref = useRef<HTMLAnchorElement>(null);
  const path = usePathname();
  const c = useSearchParams().get("c");
  const base = href.split("?")[0];
  let active = exact ? path === base : path === base || path.startsWith(`${base}/`);
  if (active && conversation !== undefined) active = (c ?? null) === conversation;
  useEffect(() => {
    // Only the row scrolls, sideways, to bring the tab into view (scrollIntoView would also move the page).
    const el = ref.current;
    const row = el?.parentElement;
    if (!reveal || !active || !el || !row) return;
    if (el.offsetLeft < row.scrollLeft || el.offsetLeft + el.offsetWidth > row.scrollLeft + row.clientWidth) {
      row.scrollLeft = el.offsetLeft - (row.clientWidth - el.offsetWidth) / 2;
    }
  }, [reveal, active]);
  return (
    <Link ref={ref} href={href} aria-current={active ? "page" : undefined} className={`${className} ${active ? activeClassName : ""}`}>
      {children}
    </Link>
  );
}
