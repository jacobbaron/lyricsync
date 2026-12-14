export const dynamic = "force-dynamic";

import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/PageHeader";
import { FailedCard, RenderingCard, SaveCutButton } from "./CutCards";

// Cuts tab (mobile redesign, phases 1 and 5): every rendered, rendering or
// failed cut across the library, newest first. Finished cuts are poster cards
// with a save-to-phone button; rendering ones update live; failed ones can be
// retried. Unrendered LLM proposals stay on their project page.

type VideoItem = { kind?: string; source?: string; clip_id?: string | null; src_start?: number; src_end?: number; speed?: number };
type Range = { source?: string; start?: number; end?: number };

type StoryRow = {
  id: string;
  title: string | null;
  status: string;
  created_at: string;
  updated_at: string | null;
  estimated_duration_secs: number | null;
  error_message: string | null;
  music_json: { song_id?: string | null } | null;
  ranges_json: Range[] | null;
  timeline_json: { tracks?: { kind?: string; items?: VideoItem[] }[] } | null;
  projects: { name: string; clips: { id: string; filename: string }[] } | null;
};

function shots(s: StoryRow): { clipId: string | null; source: string | null; secs: number }[] {
  const video = s.timeline_json?.tracks?.find((t) => t.kind === "video")?.items;
  if (video?.length) {
    return video
      .filter((i) => i.kind !== "blank" && i.source !== "blank")
      .map((i) => ({
        clipId: i.clip_id ?? null,
        source: i.source ?? null,
        secs: Math.max(0, ((i.src_end ?? 0) - (i.src_start ?? 0)) / (i.speed || 1)),
      }));
  }
  return (s.ranges_json ?? [])
    .filter((r) => r.source && r.source !== "blank")
    .map((r) => ({ clipId: null, source: r.source ?? null, secs: Math.max(0, (r.end ?? 0) - (r.start ?? 0)) }));
}

function fmt(secs: number) {
  const m = Math.floor(secs / 60);
  const s = Math.round(secs % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default async function CutsPage() {
  const supabase = await createClient();
  const { data } = await supabase
    .from("stories")
    .select(
      "id, title, status, created_at, updated_at, estimated_duration_secs, error_message, music_json, ranges_json, timeline_json, projects(name, clips(id, filename))",
    )
    .in("status", ["done", "rendering", "error"])
    .order("updated_at", { ascending: false, nullsFirst: false })
    .limit(60);

  const stories = (data ?? []) as unknown as StoryRow[];
  const rendering = stories.filter((s) => s.status === "rendering");
  const failed = stories.filter((s) => s.status === "error");
  const done = stories.filter((s) => s.status === "done");
  const titleOf = (s: StoryRow) => s.title || s.projects?.name || "Cut";
  const hasCaptions = (s: StoryRow) =>
    !!s.timeline_json?.tracks?.some((t) => t.kind === "text" && (t.items?.length ?? 0) > 0) ||
    (s.ranges_json ?? []).some((r) => (r as { overlay?: unknown }).overlay);

  const cover = (s: StoryRow) => {
    const first = shots(s)[0];
    if (!first) return null;
    const id = first.clipId ?? s.projects?.clips.find((c) => c.filename === first.source)?.id ?? null;
    return id ? `/api/clips/${id}/thumbnail` : null;
  };

  return (
    <main className="flex flex-col min-h-full">
      <PageHeader title="Cuts" wide />
      <div className="mx-auto w-full max-w-6xl px-4 pt-4 pb-8 flex flex-col gap-5">
        {rendering.map((s) => (
          <RenderingCard key={s.id} storyId={s.id} title={titleOf(s)} cover={cover(s)} startedAt={s.updated_at} />
        ))}
        {failed.map((s) => (
          <FailedCard key={s.id} storyId={s.id} title={titleOf(s)} cover={cover(s)} message={s.error_message} />
        ))}

        {done.length === 0 && rendering.length === 0 && failed.length === 0 ? (
          <div className="rounded-2xl bg-mist px-5 py-6 text-center md:max-w-md">
            <p className="text-[15px] font-semibold">No cuts yet</p>
            <p className="mt-1 text-sm text-muted">Open a project and make one. Finished cuts show up here.</p>
          </div>
        ) : (
          <ul className="grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 lg:grid-cols-5">
            {done.map((s, i) => {
              const list = shots(s);
              const secs = list.reduce((a, b) => a + b.secs, 0) || s.estimated_duration_secs || 0;
              const meta = [
                secs ? fmt(secs) : null,
                list.length ? `${list.length} shot${list.length > 1 ? "s" : ""}` : null,
                s.music_json?.song_id ? "song bed" : null,
                hasCaptions(s) ? "captions" : null,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <li key={s.id} className="animate-rise relative" style={{ ["--i" as string]: i }}>
                  <Link href={`/stories/${s.id}`} className="group flex flex-col gap-2">
                    <Poster
                      src={cover(s)}
                      className="aspect-[3/4] w-full rounded-[18px] transition-transform group-active:scale-[0.98]"
                    />
                    <span className="flex flex-col">
                      <span className="truncate text-[15px] font-semibold">{titleOf(s)}</span>
                      <span className="truncate text-xs text-muted">
                        {[s.title ? s.projects?.name : null, meta].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                  </Link>
                  <span className="pointer-events-none absolute inset-x-0 top-0 aspect-[3/4]">
                    <span className="pointer-events-auto">
                      <SaveCutButton storyId={s.id} title={titleOf(s)} />
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </main>
  );
}

function Poster({ src, className }: { src: string | null; className: string }) {
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" loading="lazy" className={`${className} bg-mist object-cover`} />
  ) : (
    <span className={`${className} block bg-mist`} />
  );
}
