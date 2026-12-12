export const dynamic = "force-dynamic";

import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { listCatalogSongs, type CatalogSongSummary } from "@/lib/catalog/data";

const STATUS_STYLE: Record<string, string> = {
  idea: "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300",
  demo: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  tracking: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300",
  mixing: "bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-300",
  released: "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300",
};

function groupByAlbum(songs: CatalogSongSummary[]) {
  const groups = new Map<string, CatalogSongSummary[]>();
  for (const s of songs) {
    const key = s.album ?? "Not on an album";
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  // Albums first (alphabetical), loose songs last.
  return [...groups.entries()].sort(([a], [b]) =>
    a === "Not on an album" ? 1 : b === "Not on an album" ? -1 : a.localeCompare(b),
  );
}

export default async function CatalogPage() {
  const supabase = await createClient();
  const songs = await listCatalogSongs(supabase);
  const { data: library } = await supabase
    .from("libraries")
    .select("name")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  return (
    <main className="flex flex-col min-h-full">
      <header className="flex items-center gap-3 px-4 py-4 border-b border-zinc-200 dark:border-zinc-800">
        <Link href="/" className="text-zinc-500 dark:text-zinc-400 text-sm" aria-label="Back">
          ←
        </Link>
        <h1 className="text-base font-semibold truncate">Songs</h1>
        {library?.name && (
          <span className="text-xs text-zinc-500 dark:text-zinc-400 truncate">{library.name}</span>
        )}
      </header>

      <div className="flex flex-col gap-8 px-4 py-6 max-w-lg mx-auto w-full">
        {songs.length === 0 && (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">No songs in the catalog yet.</p>
        )}
        {groupByAlbum(songs).map(([album, list]) => (
          <section key={album} className="flex flex-col gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              {album} · {list.length}
            </h2>
            <ul className="flex flex-col divide-y divide-zinc-100 dark:divide-zinc-800 rounded-xl border border-zinc-200 dark:border-zinc-800">
              {list.map((s) => (
                <li key={s.id}>
                  <Link
                    href={`/catalog/${s.id}`}
                    className="flex items-center gap-3 px-4 py-3 hover:bg-zinc-50 dark:hover:bg-zinc-900"
                  >
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium truncate">{s.title}</div>
                      <div className="text-xs text-zinc-500 dark:text-zinc-400">
                        {[
                          s.has_lyrics ? "lyrics" : "no lyrics yet",
                          s.audio_count ? `${s.audio_count} audio` : null,
                          s.clip_count ? `${s.clip_count} clip${s.clip_count > 1 ? "s" : ""}` : null,
                          s.bpm ? `${s.bpm} bpm` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>
                    <span className={`text-[11px] px-2 py-0.5 rounded-full ${STATUS_STYLE[s.status] ?? ""}`}>
                      {s.status}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </main>
  );
}
