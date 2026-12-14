export const dynamic = "force-dynamic";

import { Suspense } from "react";
import { LibraryBrowser } from "./LibraryBrowser";

import { PageHeader } from "@/components/PageHeader";

export default function LibraryPage() {
  return (
    <main className="flex flex-col min-h-full">
      <PageHeader title="Search" subtitle="Everything said, seen, tagged or sung, across every clip." wide />
      <Suspense fallback={<p className="p-6 text-sm text-zinc-500">Loading…</p>}>
        <LibraryBrowser />
      </Suspense>
    </main>
  );
}
