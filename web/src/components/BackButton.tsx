"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect } from "react";

// Back buttons that behave like the phone's own back: they return to the page
// you actually came from (same scroll position, same search, same tab), not
// to a fixed parent page. Only when there is no in-app page behind you (you
// opened a link straight to this page) do they go to `fallback`.
//
// NavTracker keeps a small stack of in-app URLs in sessionStorage so the
// button knows whether "back" stays inside LyricSync.

const KEY = "ls-nav-stack";

function readStack(): string[] {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
}

export function NavTracker() {
  const pathname = usePathname();
  const sp = useSearchParams();
  const url = `${pathname}${sp.toString() ? `?${sp}` : ""}`;
  useEffect(() => {
    const stack = readStack();
    if (stack[stack.length - 1] === url) return;
    // Same page with new query (search typing, filters) replaces, not pushes.
    const top = stack[stack.length - 1];
    if (top && top.split("?")[0] === pathname && (pathname === "/search" || pathname === "/library")) {
      stack[stack.length - 1] = url;
    } else if (stack[stack.length - 2] === url) {
      stack.pop(); // went back
    } else {
      stack.push(url);
    }
    sessionStorage.setItem(KEY, JSON.stringify(stack.slice(-50)));
  }, [url, pathname]);
  return null;
}

export function BackButton({
  fallback,
  className,
  children,
  label = "Back",
}: {
  fallback: string;
  className: string;
  children: React.ReactNode;
  label?: string;
}) {
  const router = useRouter();
  return (
    <Link
      href={fallback}
      aria-label={label}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        if (readStack().length > 1) {
          e.preventDefault();
          router.back();
        }
      }}
    >
      {children}
    </Link>
  );
}
