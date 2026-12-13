export const dynamic = "force-dynamic";

import Link from "next/link";
import { Suspense } from "react";
import { LibraryBrowser } from "./LibraryBrowser";

export default function LibraryPage() {
  return (
    <main className="flex flex-col min-h-full">
      <header className="flex items-center gap-3 px-4 py-4 border-b border-zinc-200 dark:border-zinc-800">
        <Link href="/" className="text-zinc-500 dark:text-zinc-400 text-sm" aria-label="Back">
          ←
        </Link>
        <h1 className="text-base font-semibold truncate">Library</h1>
        <span className="text-xs text-zinc-500 dark:text-zinc-400">tags, songs and search across every clip</span>
      </header>
      <Suspense fallback={<p className="p-6 text-sm text-zinc-500">Loading…</p>}>
        <LibraryBrowser />
      </Suspense>
    </main>
  );
}
