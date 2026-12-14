export const dynamic = "force-dynamic";

import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { Cover } from "@/components/Cover";
import { CoverHeader } from "@/components/CoverHeader";
import { coverClip, fmtClock, fmtDay, fmtDuration, getSession, shotRange, totalSecs } from "@/lib/library/sessions";

export default async function SessionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const session = await getSession(supabase, id);
  if (!session) notFound();
  const { tag, clips, chips } = session;

  const { start: first, end: last } = shotRange(clips);
  const day = fmtDay(first, { weekday: "short", month: "short", day: "numeric" });
  const lastDay = fmtDay(last, { weekday: "short", month: "short", day: "numeric" });
  const meta = [
    lastDay && lastDay !== day ? `${day} – ${lastDay}` : day,
    `${clips.length} clip${clips.length === 1 ? "" : "s"}`,
    clips.length ? fmtDuration(totalSecs(clips)) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <main className="flex flex-col min-h-full">
      <CoverHeader clipId={coverClip(clips)?.id} back="/" />

      <div className="mx-auto flex w-full max-w-lg flex-col gap-4 px-4 pt-5 md:max-w-5xl">
        <div className="flex flex-col gap-1">
          <h1 className="font-serif text-[38px] leading-[1.02] tracking-[-0.01em]">{tag.name}</h1>
          <p className="text-sm text-muted">{meta}</p>
        </div>

        {chips.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {chips.map((c) => (
              <li key={c.id}>
                <Link
                  href={`/library?tag=${id}&tag=${c.id}`}
                  className={`inline-flex h-8 items-center rounded-full px-3 text-[13px] font-medium ${
                    c.kind === "place" ? "border border-line bg-white" : "bg-mist"
                  }`}
                >
                  {c.name}
                </Link>
              </li>
            ))}
          </ul>
        )}

        <Link href={`/library?tag=${id}`} className="btn-primary md:max-w-xs">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
          </svg>
          Search and share these clips
        </Link>

        <div className="flex items-baseline justify-between pt-2">
          <h2 className="text-[17px] font-semibold">Clips</h2>
          <span className="text-sm text-muted">In the order they were shot</span>
        </div>
      </div>

      {clips.length === 0 ? (
        <p className="mx-auto w-full max-w-lg px-4 py-6 text-sm text-muted">No clips in this session yet.</p>
      ) : (
        <ul className="mx-auto grid w-full max-w-lg grid-cols-3 gap-1 px-4 pt-3 pb-8 md:max-w-5xl md:grid-cols-6">
          {clips.map((c) => (
            <li key={c.id}>
              <Link
                href={`/projects/${c.project_id}/clips/${c.id}?from=/sessions/${id}`}
                className="relative block aspect-[3/4] overflow-hidden rounded-[10px] transition-transform active:scale-[0.97]"
              >
                <Cover clipId={c.id} alt={c.filename} className="h-full w-full" />
                {c.duration_secs ? (
                  <span className="absolute right-1.5 bottom-1.5 rounded-md bg-black/55 px-1.5 py-0.5 text-[11px] font-semibold text-white tabular-nums">
                    {fmtClock(c.duration_secs)}
                  </span>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
