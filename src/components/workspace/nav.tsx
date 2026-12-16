"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

interface NavLinkProps {
  href: string;
  children: ReactNode;
  /** Active only on this exact path (the chat page), not on its sub-pages. */
  exact?: boolean;
  /** For chat links: the conversation this link opens (null for a new chat). */
  conversation?: string | null;
  className?: string;
  activeClassName?: string;
}

export function NavLink({ href, children, exact, conversation, className = "", activeClassName = "bg-selected text-ink" }: NavLinkProps) {
  const path = usePathname();
  const c = useSearchParams().get("c");
  const base = href.split("?")[0];
  let active = exact ? path === base : path === base || path.startsWith(`${base}/`);
  if (active && conversation !== undefined) active = (c ?? null) === conversation;
  return (
    <Link href={href} aria-current={active ? "page" : undefined} className={`${className} ${active ? activeClassName : ""}`}>
      {children}
    </Link>
  );
}
