export const dynamic = "force-dynamic";

import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCatalogSong } from "@/lib/catalog/data";
import type { LyricLine } from "@/lib/catalog/lyrics";
import { presignDownload } from "@/lib/r2/client";
import { PageHeader } from "@/components/PageHeader";
import { multicamCounts } from "@/lib/songs/multicam";

const SINGER_STYLE: Record<string, string> = {
  syd: "text-pink-600 dark:text-pink-400",
  jacob: "text-sky-600 dark:text-sky-400",
  both: "text-violet-600 dark:text-violet-400",
};

function groupSections(lines: LyricLine[]) {
  const out: Array<{ section: string | null; lines: LyricLine[] }> = [];
  for (const l of lines) {
    const last = out[out.length - 1];
    if (last && last.section === l.section) last.lines.push(l);
    else out.push({ section: l.section, lines: [l] });
  }
  return out;
}

function fmtDate(iso: string | null) {
  if (!iso) return "date unknown";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function fmtDur(s: number | null) {
  if (!s) return "";
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.round(s % 60)).padStart(2, "0")}`;
}


export default async function CatalogSongPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const song = await getCatalogSong(supabase, id);
  if (!song) notFound();

  const audio = await Promise.all(
    song.audio.map(async (a) => ({
      ...a,
      url: a.r2_key ? await presignDownload(a.r2_key).catch(() => null) : null,
    })),
  );
  const angleCount = (await multicamCounts(supabase, id)).get(id) ?? 0;
  const hasSingers = song.lyrics?.lines.some((l) => l.singer) ?? false;

  return (
    <main className="flex flex-col min-h-full">
      <PageHeader back="/catalog" title={song.title} />

      <div className="flex flex-col gap-6 px-4 py-6 max-w-lg mx-auto w-full">
        <div className="text-xs text-zinc-500 dark:text-zinc-400 flex flex-wrap gap-x-3 gap-y-1">
          {song.album && <span>{song.album}</span>}
          <span>{song.status}</span>
          {song.bpm && <span>{song.bpm} bpm</span>}
          {song.musical_key && <span>key {song.musical_key}</span>}
          {song.aliases.length > 0 && <span>also: {song.aliases.join(", ")}</span>}
        </div>

        {angleCount > 0 && (
          <Link
            href={`/catalog/${id}/angles`}
            className="flex items-center justify-between rounded-2xl bg-ink px-4 py-3.5 text-white active:scale-[0.99] transition-transform"
          >
            <span className="flex flex-col">
              <span className="font-serif text-xl leading-tight">Watch all angles</span>
              <span className="text-xs text-white/60">
                {angleCount} phone video{angleCount === 1 ? "" : "s"} synced to the master
              </span>
            </span>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
          </Link>
        )}

        {audio.length > 0 && (
          <section className="flex flex-col gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Audio</h2>
            {audio.map((a) => (
              <div key={a.id} className="flex flex-col gap-1 rounded-lg border border-zinc-200 dark:border-zinc-800 p-3">
                <div className="text-sm truncate">
                  {a.filename} <span className="text-xs text-zinc-500">· {a.kind}{a.stem_type ? ` (${a.stem_type})` : ""}</span>
                </div>
                {a.url && <audio controls preload="none" src={a.url} className="w-full h-8" />}
              </div>
            ))}
          </section>
        )}

        {song.clips.length > 0 && (
          <section className="flex flex-col gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
              Footage · {song.clips.length}
            </h2>
            <ul className="flex flex-col gap-1">
              {song.clips.map((c) => (
                <li key={c.id} className="text-sm flex items-baseline gap-2">
                  {c.project_id ? (
                    <Link href={`/projects/${c.project_id}`} className="hover:underline truncate">
                      {c.filename}
                    </Link>
                  ) : (
                    <span className="truncate">{c.filename}</span>
                  )}
                  <span className="text-xs text-zinc-500 shrink-0">
                    {fmtDate(c.recorded_at)} {fmtDur(c.duration_secs)}
                    {c.project_name ? ` · ${c.project_name}` : ""}
                    {c.status === "proposed" ? " · suggested" : ""}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="flex flex-col gap-3">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
            Lyrics{song.lyrics ? ` · v${song.lyrics.version}` : ""}
          </h2>
          {hasSingers && (
            <div className="flex gap-3 text-xs">
              <span className={SINGER_STYLE.syd}>Syd</span>
              <span className={SINGER_STYLE.jacob}>Jacob</span>
              <span className={SINGER_STYLE.both}>Both</span>
            </div>
          )}
          {!song.lyrics && <p className="text-sm text-zinc-500">No lyrics yet.</p>}
          {song.lyrics &&
            groupSections(song.lyrics.lines).map((sec, i) => (
              <div key={i} className="flex flex-col gap-0.5">
                {sec.section && (
                  <div className="text-[11px] uppercase tracking-wide text-zinc-400 mb-1">{sec.section}</div>
                )}
                {sec.lines.map((l, j) => (
                  <div key={j} className="flex flex-col">
                    {l.chords && (
                      <span className="font-mono text-[11px] text-zinc-400 leading-tight">{l.chords}</span>
                    )}
                    <span
                      className={`text-[15px] leading-snug ${l.backing ? "italic text-zinc-400" : ""} ${
                        l.singer && !l.backing ? SINGER_STYLE[l.singer] ?? "" : ""
                      }`}
                    >
                      {l.text}
                    </span>
                  </div>
                ))}
              </div>
            ))}
        </section>

        {song.notes && <p className="text-sm text-zinc-500 whitespace-pre-wrap">{song.notes}</p>}
      </div>
    </main>
  );
}
