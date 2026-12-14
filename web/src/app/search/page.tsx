export const dynamic = "force-dynamic";

import { Suspense } from "react";
import { SearchView } from "./SearchView";

// The Search tab (mobile redesign, phase 4). The full tag-tree browser is
// still at /library.
export default function SearchPage() {
  return (
    <main className="flex min-h-full flex-col">
      <Suspense fallback={<p className="p-6 text-sm text-muted">Loading…</p>}>
        <SearchView />
      </Suspense>
    </main>
  );
}
