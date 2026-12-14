"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";

// The app's main navigation (mobile redesign, phase 1).
// Phones: a fixed bottom tab bar. md and up: the same four tabs as a slim top bar.

type Tab = { key: string; label: string; href: string; match: (p: string) => boolean; icon: React.ReactNode };

const icon = (d: React.ReactNode) => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);

export const TABS: Tab[] = [
  {
    key: "home", label: "Home", href: "/",
    match: (p) => p === "/" || p.startsWith("/projects"),
    icon: icon(<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />),
  },
  {
    key: "search", label: "Search", href: "/search",
    match: (p) => p.startsWith("/search") || p.startsWith("/library"),
    icon: icon(<><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>),
  },
  {
    key: "cuts", label: "Cuts", href: "/cuts",
    match: (p) => p.startsWith("/cuts") || p.startsWith("/stories"),
    icon: icon(<><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12" /></>),
  },
  {
    key: "songs", label: "Songs", href: "/catalog",
    match: (p) => p.startsWith("/catalog"),
    icon: icon(<><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></>),
  },
];

/** Pages that stand alone, without the app's navigation. */
const HIDDEN = ["/login", "/auth"];

export function TabBar() {
  const pathname = usePathname() ?? "/";
  // The clip player is full screen; its own back button leads out.
  const hidden = HIDDEN.some((p) => pathname.startsWith(p)) || /^\/projects\/[^/]+\/clips\/[^/]+\/?$/.test(pathname) ||
    /^\/catalog\/[^/]+\/angles\/?$/.test(pathname);

  // Reserve room under the page for the fixed bar (globals.css .has-tabbar).
  useEffect(() => {
    document.body.classList.toggle("has-tabbar", !hidden);
  }, [hidden]);

  if (hidden) return null;

  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-white/95 backdrop-blur pb-[env(safe-area-inset-bottom)]
                 md:sticky md:top-0 md:bottom-auto md:order-first md:border-t-0 md:border-b md:pb-0"
    >
      <div className="mx-auto flex h-[68px] max-w-lg items-start justify-around pt-2 md:h-14 md:max-w-5xl md:items-center md:justify-start md:gap-1 md:px-4 md:pt-0">
        <Link href="/" className="hidden md:mr-6 md:block font-serif text-2xl leading-none text-ink">
          LyricSync
        </Link>
        {TABS.map((t) => {
          const active = t.match(pathname);
          return (
            <Link
              key={t.key}
              href={t.href}
              aria-current={active ? "page" : undefined}
              className={`flex w-[72px] flex-col items-center gap-[3px] text-[11px] transition-colors
                          md:w-auto md:flex-row md:gap-2 md:rounded-full md:px-3 md:py-2 md:text-sm
                          ${active ? "font-semibold text-ink md:bg-mist" : "font-medium text-muted hover:text-ink"}`}
            >
              <span key={active ? "on" : "off"} className={`md:hidden ${active ? "animate-pop" : ""}`}>{t.icon}</span>
              {t.label}
              <span
                aria-hidden="true"
                className={`h-1 w-1 rounded-full md:hidden ${active ? "bg-accent" : "bg-transparent"}`}
              />
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
