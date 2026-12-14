"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ShareClips } from "@/app/library/ShareClips";
import { BackButton } from "@/components/BackButton";
import { AddTagSheet, type SongOption, type TagNode } from "./AddTagSheet";

// Full-screen clip player + tap-to-tag faces (mobile redesign, phase 3).
// Tags come from GET /api/clips/{id}/tags; a face tag is a person tag posted
// with the paused frame's time and the tapped region (POST same route).
// Nothing here names anyone automatically: a person always picks the name.

type Clip = {
  id: string;
  projectId: string;
  filename: string;
  durationSecs: number | null;
  recordedAt: string | null;
  description: string | null;
  projectName: string | null;
};

type Region = { x: number; y: number; w: number; h: number };

type ClipTag = {
  id: string;
  tag_id: string;
  start_s: number | null;
  end_s: number | null;
  region: Region | null;
  status: string;
  source: string;
  path: string | null;
  kind: string | null;
};

type Person = { id: string; name: string; path: string };

type ClipSong = { id: string; song_id: string; start_s: number | null; status: string; title: string | null };

type TagTreeNode = TagNode;

const leaf = (path: string | null) => (path ?? "").split(/\s*\/\s*/).pop() ?? "";

function clock(t: number) {
  if (!isFinite(t) || t < 0) t = 0;
  const m = Math.floor(t / 60);
  return `${m}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
}

/** The video's picture inside its object-contain box, in element pixels. */
function contentBox(v: HTMLVideoElement) {
  const r = v.getBoundingClientRect();
  const vw = v.videoWidth || r.width;
  const vh = v.videoHeight || r.height;
  const s = Math.min(r.width / vw, r.height / vh);
  const w = vw * s;
  const h = vh * s;
  return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, w, h, offX: (r.width - w) / 2, offY: (r.height - h) / 2 };
}

const Icon = ({ d, size = 22, w = 2 }: { d: React.ReactNode; size?: number; w?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={w}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);

export function ClipPlayer({
  clip,
  back,
  startAt = null,
  mediaUrl = null,
}: {
  clip: Clip;
  back: string;
  startAt?: number | null;
  mediaUrl?: string | null;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [t, setT] = useState(0);
  const [duration, setDuration] = useState(clip.durationSecs ?? 0);
  const [tags, setTags] = useState<ClipTag[]>([]);
  const [tree, setTree] = useState<TagNode[]>([]);
  const [clipSongs, setClipSongs] = useState<ClipSong[]>([]);
  const [catalog, setCatalog] = useState<SongOption[]>([]);
  const [adding, setAdding] = useState(false);
  const [tagging, setTagging] = useState(false);
  const [tap, setTap] = useState<Region | null>(null);
  const [newName, setNewName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [popped, setPopped] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [, setLayout] = useState(0); // re-measure face rings on resize

  const loadTags = useCallback(async () => {
    const res = await fetch(`/api/clips/${clip.id}/tags`);
    if (!res.ok) return;
    const d = await res.json();
    setTags((d.tags ?? []) as ClipTag[]);
    setClipSongs((d.songs ?? []) as ClipSong[]);
  }, [clip.id]);

  const loadTree = useCallback(async () => {
    const d = await fetch("/api/tags")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (d) setTree(d.tags ?? []);
  }, []);

  useEffect(() => {
    loadTags();
    fetch("/api/catalog/songs")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setCatalog(((d.songs ?? []) as SongOption[]).map((s) => ({ id: s.id, title: s.title, album: s.album }))))
      .catch(() => {});
    loadTree();
    const onResize = () => setLayout((n) => n + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [loadTags, loadTree]);

  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(h);
  }, [toast]);

  const live = tags.filter((x) => x.status === "approved");
  const wholeClip = live.filter((x) => x.start_s == null && x.kind !== "flag");
  const timed = live.filter((x) => x.start_s != null).sort((a, b) => a.start_s! - b.start_s!);
  const faces = timed.filter((x) => x.kind === "person" && x.region);
  const moments = timed.filter((x) => !(x.kind === "person" && x.region));
  // Faces tagged on (about) this frame, drawn as rings while paused.
  const facesHere = !playing ? faces.filter((f) => Math.abs(f.start_s! - t) < 0.75) : [];

  const people = useMemo(() => {
    const out: Person[] = [];
    const walk = (ns: TagTreeNode[]) =>
      ns.forEach((n) => {
        if (n.kind === "person" && n.children.length === 0 && n.status !== "archived")
          out.push({ id: n.id, name: n.name, path: n.path });
        walk(n.children);
      });
    walk(tree);
    return out;
  }, [tree]);

  const songsHere = clipSongs.filter((s) => s.status !== "rejected" && s.start_s == null);
  const onClip = useMemo(
    () => ({
      tags: new Map(tags.filter((x) => x.start_s == null && x.status !== "rejected").map((x) => [x.tag_id, x.id])),
      songs: new Set(clipSongs.filter((s) => s.status !== "rejected" && s.start_s == null).map((s) => s.song_id)),
    }),
    [tags, clipSongs],
  );

  const sortedWhole = useMemo(() => {
    const order: Record<string, number> = { session: 0, person: 1, pet: 2, place: 3 };
    return [...wholeClip].sort((a, b) => (order[a.kind ?? ""] ?? 9) - (order[b.kind ?? ""] ?? 9));
  }, [wholeClip]);

  const seek = (s: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, Math.min(s, duration || s));
    setT(v.currentTime);
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  };

  const startTagging = () => {
    videoRef.current?.pause();
    window.scrollTo({ top: 0, behavior: "smooth" });
    setTagging(true);
    setTap(null);
    setNewName(null);
    setError(null);
  };

  const stopTagging = () => {
    setTagging(false);
    setTap(null);
    setNewName(null);
  };

  const onVideoClick = (e: React.MouseEvent<HTMLVideoElement>) => {
    if (!tagging) return togglePlay();
    const v = e.currentTarget;
    const b = contentBox(v);
    const px = (e.clientX - b.left) / b.w;
    const py = (e.clientY - b.top) / b.h;
    if (px < 0 || px > 1 || py < 0 || py > 1) return;
    const size = 0.2 * Math.min(b.w, b.h);
    const w = Math.min(1, size / b.w);
    const h = Math.min(1, size / b.h);
    setTap({
      x: Math.max(0, Math.min(1 - w, px - w / 2)),
      y: Math.max(0, Math.min(1 - h, py - h / 2)),
      w,
      h,
    });
  };

  const tagPerson = async (path: string, name: string) => {
    if (!tap) return;
    setError(null);
    const at = Math.round((videoRef.current?.currentTime ?? t) * 100) / 100;
    const region = tap;
    // Show the ring and chip at once; the save runs behind it.
    const tempId = `pending-${Date.now()}`;
    const known = people.find((p) => p.path === path);
    setTags((cur) => [
      ...cur,
      {
        id: tempId,
        tag_id: known?.id ?? tempId,
        start_s: at,
        end_s: at,
        region,
        status: "approved",
        source: "human",
        path,
        kind: "person",
      },
    ]);
    setPopped(tempId);
    setToast(`Tagged ${name} at ${clock(at)}`);
    stopTagging();
    try {
      const res = await fetch(`/api/clips/${clip.id}/tags`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tag: path, kind: "person", start_s: at, end_s: at, region, note: "face, tagged by hand" }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      await Promise.all([loadTags(), known ? null : loadTree()]);
      setPopped(body.clip_tag_id ?? null);
    } catch (err) {
      setTags((cur) => cur.filter((x) => x.id !== tempId));
      setToast(`Couldn't save ${name}: ${(err as Error).message}`);
    }
  };


  const v = videoRef.current;
  const box = v ? contentBox(v) : null;
  const ring = (r: Region) =>
    box
      ? { left: box.offX + (r.x + r.w / 2) * box.w, top: box.offY + (r.y + r.h / 2) * box.h, size: Math.max(r.w * box.w, r.h * box.h) }
      : null;
  const tapRing = tap ? ring(tap) : null;
  const shot = clip.recordedAt
    ? new Date(clip.recordedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
    : null;

  return (
    <main className="dark relative flex min-h-[100svh] flex-col bg-[#0b0b0b] text-white">
      <div className="animate-cover relative h-[62svh] min-h-[320px] w-full overflow-hidden bg-black">
        <video
          ref={videoRef}
          src={mediaUrl ?? `/api/clips/${clip.id}/media`}
          poster={`/api/clips/${clip.id}/thumbnail`}
          playsInline
          preload="auto"
          onClick={onVideoClick}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(e) => setT(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => {
            if (isFinite(e.currentTarget.duration)) setDuration(e.currentTarget.duration);
            // Opened from a search hit: start at the moment that matched.
            if (startAt != null && e.currentTarget.currentTime === 0) {
              e.currentTarget.currentTime = startAt;
              setT(startAt);
            }
            setLayout((n) => n + 1);
          }}
          className={`h-full w-full object-contain ${tagging ? "cursor-crosshair" : "cursor-pointer"}`}
        />

        {facesHere.map((f) => {
          const r = ring(f.region!);
          if (!r) return null;
          return (
            <span key={f.id} className="pointer-events-none absolute" style={{ left: r.left, top: r.top }}>
              <span
                className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white/80"
                style={{ width: r.size, height: r.size }}
              />
              <span
                className="absolute -translate-x-1/2 whitespace-nowrap rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-ink"
                style={{ top: r.size / 2 + 6 }}
              >
                {leaf(f.path)}
              </span>
            </span>
          );
        })}

        {tapRing && (
          <span className="pointer-events-none absolute" style={{ left: tapRing.left, top: tapRing.top }}>
            <span
              className="animate-pop absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-[2.5px] border-dashed border-white"
              style={{ width: tapRing.size, height: tapRing.size }}
            />
          </span>
        )}

        {!playing && !tagging && (
          <button
            type="button"
            aria-label="Play"
            onClick={togglePlay}
            className="absolute top-1/2 left-1/2 flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/45 backdrop-blur"
          >
            <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z" fill="#fff" /></svg>
          </button>
        )}

        {tagging && !tap && (
          <span className="pointer-events-none absolute inset-x-4 bottom-5 text-center text-sm font-medium text-white drop-shadow">
            Tap a face, then pick who it is
          </span>
        )}

        <div className="absolute inset-x-4 top-[max(16px,env(safe-area-inset-top))] flex justify-between">
          {tagging ? (
            <button
              type="button"
              onClick={stopTagging}
              aria-label="Stop tagging"
              className="flex h-11 w-11 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur"
            >
              <Icon d={<path d="M18 6 6 18M6 6l12 12" />} />
            </button>
          ) : (
            <BackButton
              fallback={back}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur"
            >
              <Icon d={<path d="m15 18-6-6 6-6" />} />
            </BackButton>
          )}
        </div>
      </div>

      <div className="mx-auto flex w-full max-w-lg flex-col gap-4 px-4 pt-4 pb-10">
        {/* Scrubber with tagged moments marked */}
        <div className="flex flex-col gap-1.5">
          <div className="relative h-7">
            {duration > 0 &&
              timed.map((m) => (
                <span
                  key={m.id}
                  aria-hidden="true"
                  className={`absolute top-0.5 h-2 w-[3px] -translate-x-1/2 rounded-full ${m.kind === "person" ? "bg-white/60" : "bg-accent"}`}
                  style={{ left: `${(m.start_s! / duration) * 100}%` }}
                />
              ))}
            <input
              type="range"
              aria-label="Seek"
              min={0}
              max={duration || 1}
              step={0.05}
              value={Math.min(t, duration || 1)}
              onChange={(e) => seek(Number(e.target.value))}
              className="scrubber absolute inset-x-0 top-2.5 w-full"
              style={{ ["--p" as string]: `${duration ? (t / duration) * 100 : 0}%` }}
            />
          </div>
          <div className="flex justify-between text-xs text-white/70 tabular-nums">
            <span>{clock(t)}</span>
            <span>{clock(duration)}</span>
          </div>
        </div>

        {moments.length + faces.length > 0 && (
          <div className="-mx-4 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none]">
            {timed.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => seek(m.start_s!)}
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3 text-[13px] font-medium ${
                  popped === m.id ? "animate-pop" : ""
                }`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${m.kind === "person" ? "bg-white" : "bg-accent"}`} />
                {leaf(m.path)} · {clock(m.start_s!)}
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-col gap-1">
          <span className="text-[15px] font-semibold">
            {[clip.filename, shot, clip.projectName].filter(Boolean).join(" · ")}
          </span>
          {clip.description && <p className="text-[13px] leading-relaxed text-white/75">{clip.description}</p>}
        </div>

        {sortedWhole.length + songsHere.length > 0 && (
          <ul className="flex flex-wrap gap-2" aria-label="Tags">
            {songsHere.map((s) => (
              <li key={s.id}>
                <Link
                  href={`/catalog/${s.song_id}`}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium ${
                    s.status === "proposed" ? "border border-dashed border-white/40" : "bg-white/10"
                  }`}
                >
                  <span aria-hidden="true">♪</span>
                  {s.title ?? "Song"}
                  {s.status === "proposed" && <span className="text-white/60">?</span>}
                </Link>
              </li>
            ))}
            {sortedWhole.map((x) => (
              <li key={x.id}>
                <Link
                  href={`/search?tag=${x.tag_id}`}
                  className={`inline-flex h-8 items-center rounded-full px-3 text-[13px] font-medium ${
                    x.kind === "session" ? "bg-accent text-ink" : "bg-white/10"
                  }`}
                >
                  {leaf(x.path)}
                </Link>
              </li>
            ))}
          </ul>
        )}

        <button
          type="button"
          onClick={() => {
            videoRef.current?.pause();
            setAdding(true);
          }}
          className="inline-flex min-h-[50px] items-center justify-center gap-2 rounded-full bg-accent text-[15px] font-semibold text-ink"
        >
          <Icon size={19} d={<path d="M12 5v14M5 12h14" />} />
          Add a tag
        </button>

        <div className="flex gap-2.5">
          <button
            type="button"
            onClick={tagging ? stopTagging : startTagging}
            className={`inline-flex min-h-[50px] flex-1 items-center justify-center gap-2 rounded-full text-[15px] font-semibold ${
              tagging ? "bg-white text-ink" : "bg-white/10 text-white"
            }`}
          >
            <Icon size={19} d={<><circle cx="12" cy="12" r="9" /><path d="M8.5 14.5s1.2 1.5 3.5 1.5 3.5-1.5 3.5-1.5M9 9.5h.01M15 9.5h.01" /></>} />
            {tagging ? "Cancel" : "Tag a face"}
          </button>
          <div className="flex-1 [&_button]:!min-h-[50px] [&_button]:!rounded-full">
            <ShareClips clips={[{ id: clip.id, filename: clip.filename }]} compact />
          </div>
        </div>

        <Link
          href={`/projects/${clip.projectId}/clips/${clip.id}/audio`}
          className="self-start text-[13px] text-white/70 underline-offset-4 hover:underline"
        >
          Waveform, speech and word timing ›
        </Link>
      </div>

      {/* Who's this? */}
      {tagging && tap && (
        <div className="fixed inset-x-0 bottom-0 z-50 flex justify-center">
          <div className="animate-sheet w-full max-w-lg rounded-t-[26px] bg-white px-5 pt-2.5 pb-[max(20px,env(safe-area-inset-bottom))] text-ink shadow-[0_-8px_30px_rgba(0,0,0,0.25)]">
            <span className="mx-auto mb-3 block h-[5px] w-9 rounded-full bg-line" />
            <h2 className="font-serif text-[32px] leading-[1.05]">Who&apos;s this?</h2>
            <p className="mt-1 text-[13px] text-muted">Only you name people. Nothing is guessed.</p>

            {newName === null ? (
              <div className="mt-4 grid grid-cols-4 gap-x-2 gap-y-3.5">
                {people.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => tagPerson(p.path, p.name)}
                    className="flex flex-col items-center gap-1.5 transition-transform active:scale-95 disabled:opacity-50"
                  >
                    <span className="flex h-14 w-14 items-center justify-center rounded-full bg-mist text-xl font-semibold">
                      {p.name.charAt(0)}
                    </span>
                    <span className="max-w-full truncate text-[13px] font-medium">{p.name}</span>
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setNewName("")}
                  className="flex flex-col items-center gap-1.5 transition-transform active:scale-95"
                >
                  <span className="flex h-14 w-14 items-center justify-center rounded-full border-[1.5px] border-dashed border-zinc-300">
                    <Icon d={<path d="M12 5v14M5 12h14" />} />
                  </span>
                  <span className="text-[13px] font-medium">New</span>
                </button>
              </div>
            ) : (
              <form
                className="mt-4 flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const n = newName.trim();
                  if (n) tagPerson(`People/${n}`, n);
                }}
              >
                <input
                  autoFocus
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Their name"
                  maxLength={80}
                  aria-label="New person's name"
                  className="min-h-11 flex-1 rounded-full bg-mist px-4 text-base outline-none focus:ring-2 focus:ring-ink"
                />
                <button type="submit" disabled={!newName.trim()} className="btn-primary">
                  Tag
                </button>
              </form>
            )}
            {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
          </div>
        </div>
      )}

      {adding && (
        <AddTagSheet
          clipId={clip.id}
          tree={tree}
          songs={catalog}
          onClip={onClip}
          onClose={() => setAdding(false)}
          onToast={setToast}
          onChanged={({ newTag }) => {
            loadTags();
            if (newTag) loadTree();
          }}
        />
      )}

      {toast && (
        <div
          role="status"
          className={`animate-pop fixed inset-x-0 z-[60] ${adding ? "top-[max(16px,env(safe-area-inset-top))]" : "bottom-6"} mx-auto w-max max-w-[90vw] rounded-full bg-white px-4 py-2.5 text-sm font-semibold text-ink shadow-lg`}
        >
          {toast}
        </div>
      )}
    </main>
  );
}
