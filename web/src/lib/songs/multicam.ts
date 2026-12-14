import type { SupabaseClient } from "@supabase/supabase-js";
import { presignDownload } from "@/lib/r2/client";

// Multicam song view: every phone video of a song, placed on the song's master
// bounce so they all play in sync with it.
//
// Data (written by song ID, see docs/multicam.md):
//   songs            the bounce: kind 'master', linked by catalog_song_id
//                    (newest wins). Private reference audio: it is only ever
//                    signed for the caller's own browser here.
//   clip_alignments  one row per matched span of a video against that bounce:
//                    footage_start..footage_end in clip time, song_start = the
//                    bounce time at footage_start.
//   clip_songs       the same span with its Logic take ('03_09') and status.
//
// Everything is placed on one clock, the bounce time ("song time"):
//   clip_t = song_t - offset, offset = song_start - footage_start.

export type MulticamAngle = {
  /** clip_alignments id: one span of one video. */
  id: string;
  clipId: string;
  projectId: string | null;
  filename: string;
  phone: string;
  /** Song time where this span starts and ends. */
  songIn: number;
  songOut: number;
  /** song_t = clip_t + offset */
  offset: number;
  /** Full clip length (the video can play past the matched span). */
  clipDuration: number | null;
  confidence: number | null;
  method: string | null;
  status: string;
  /** Playback URL: a small proxy when one exists, else the original. */
  url: string | null;
  isProxy: boolean;
  /** The raw take mix of this pass (private, never sent to a third party)
   *  and where this video sits in it: take_t = clip_t + takeOffset. */
  takeMixUrl: string | null;
  takeOffset: number | null;
};

export type MulticamTake = {
  key: string;
  /** "Take 03.09" when the Logic take is known; else null (shown by time). */
  label: string | null;
  /** Wall-clock ms when the bounce's 0:00 fell during this pass, if known. */
  startsAt: number | null;
  songIn: number;
  songOut: number;
  angles: MulticamAngle[];
};

export type MulticamSong = {
  id: string;
  title: string;
  master: { id: string; filename: string | null; duration: number | null; url: string | null } | null;
  takes: MulticamTake[];
};

/** Which phone filmed it, from the filename pattern (no device field yet). */
export function phoneLabel(filename: string): string {
  const f = filename.toUpperCase();
  if (f.startsWith("PXL_")) return "Drum phone";
  const m = /^IMG_(\d{4})/.exec(f);
  if (m) {
    const n = Number(m[1]);
    if (n >= 6700 && n < 6800) return "Guitar phone";
    if (n >= 2300 && n < 2400) return "Phone 3";
    return `Phone ${m[1]}`;
  }
  return filename.replace(/\.[^.]+$/, "");
}

/** When the clip started recording (epoch seconds). Pixel filenames carry the
 *  UTC start (PXL_YYYYMMDD_HHMMSSmmm); their recorded_at can be the end. */
export function clipStartEpoch(filename: string, recordedAt: string | null): number | null {
  const m = /^PXL_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})(\d{3})/.exec(filename);
  if (m) {
    const [y, mo, d, h, mi, se, ms] = m.slice(1).map(Number);
    return Date.UTC(y, mo - 1, d, h, mi, se, ms) / 1000;
  }
  if (!recordedAt) return null;
  const t = Date.parse(recordedAt);
  return isFinite(t) ? t / 1000 : null;
}

type Row = Record<string, unknown>;
const num = (v: unknown): number | null => (v == null || v === "" || !isFinite(Number(v)) ? null : Number(v));
const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));

export async function loadMulticamSong(supabase: SupabaseClient, catalogSongId: string): Promise<MulticamSong | null> {
  const { data: song } = await supabase.from("catalog_songs").select("id, title").eq("id", catalogSongId).maybeSingle();
  if (!song) return null;

  const { data: masters } = await supabase
    .from("songs")
    .select("id, filename, duration_secs, r2_key, status, created_at")
    .eq("catalog_song_id", catalogSongId)
    .eq("kind", "master")
    .eq("status", "ready")
    .order("created_at", { ascending: false })
    .limit(1);
  const m = masters?.[0];
  if (!m) return { id: song.id, title: song.title, master: null, takes: [] };

  // Select * on the embeds so the page keeps working before or after newer
  // columns (clips.proxy_r2_key, clip_songs.take) exist.
  const [{ data: aligns }, { data: links }, { data: mixRows }] = await Promise.all([
    supabase
      .from("clip_alignments")
      .select("id, clip_id, footage_start, footage_end, song_start, confidence, method, status, clips(*)")
      .eq("song_id", m.id)
      .eq("status", "ready")
      .not("song_start", "is", null),
    supabase.from("clip_songs").select("*").eq("song_id", catalogSongId).neq("status", "rejected"),
    // Rough mixes of each recorded pass ("Take 04 - Song.mp3"), by pass number.
    supabase
      .from("songs")
      .select("id, filename, r2_key, stem_type")
      .eq("catalog_song_id", catalogSongId)
      .eq("kind", "stem")
      .eq("stem_type", "take_mix")
      .eq("status", "ready"),
  ]);
  const mixKeyByPass = new Map<string, string>();
  for (const r of (mixRows ?? []) as Row[]) {
    const m = /^Take (\d+)\b/.exec(String(r.filename ?? ""));
    if (m && r.r2_key) mixKeyByPass.set(m[1], String(r.r2_key));
  }
  const mixUrlByPass = new Map<string, string>();
  await Promise.all(
    [...mixKeyByPass].map(([p, k]) => presignDownload(k, 3 * 3600).then((u) => { mixUrlByPass.set(p, u); }, () => {})),
  );

  const linksByClip = new Map<string, Row[]>();
  for (const l of (links ?? []) as Row[]) {
    const k = String(l.clip_id);
    linksByClip.set(k, [...(linksByClip.get(k) ?? []), l]);
  }

  // 1) One angle per (clip, offset): overlapping spans of the same clip at
  //    the same offset are the same footage, so merge them.
  type Pending = { angle: MulticamAngle; take: string | null; zero: number | null; r2: string };
  const pending: Pending[] = [];
  for (const a of (aligns ?? []) as Row[]) {
    const clip = one(a.clips as Row | Row[] | null);
    if (!clip || !clip.r2_key) continue;
    const fs = num(a.footage_start) ?? 0;
    const fe = num(a.footage_end) ?? num(clip.duration_secs) ?? fs;
    const offset = (num(a.song_start) ?? 0) - fs;

    // The clip_songs row for this span: same clip, start nearest footage_start.
    const cands = linksByClip.get(String(a.clip_id)) ?? [];
    let link: Row | null = null;
    let best = Infinity;
    for (const l of cands) {
      const d = Math.abs((num(l.start_s) ?? 0) - fs);
      if (d < best) { best = d; link = l; }
    }
    if (link && best > 5 && cands.length > 1) link = null;

    const prev = pending.find((p) => p.angle.clipId === String(a.clip_id) && Math.abs(p.angle.offset - offset) < 0.05);
    if (prev) {
      prev.angle.songIn = Math.min(prev.angle.songIn, fs + offset);
      prev.angle.songOut = Math.max(prev.angle.songOut, fe + offset);
      prev.take ??= (link?.take as string | null | undefined) ?? null;
      continue;
    }
    const filename = String(clip.filename ?? "");
    const start = clipStartEpoch(filename, clip.recorded_at as string | null);
    pending.push({
      angle: {
        id: String(a.id),
        clipId: String(a.clip_id),
        projectId: (clip.project_id as string | null) ?? null,
        filename,
        phone: phoneLabel(filename),
        songIn: fs + offset,
        songOut: fe + offset,
        offset,
        clipDuration: num(clip.duration_secs),
        confidence: num(a.confidence),
        method: (a.method as string | null) ?? null,
        status: (link?.status as string | undefined) ?? "confirmed",
        url: null,
        isProxy: Boolean(clip.proxy_r2_key),
        // A Logic take "04_13": the pass is the first number.
        takeMixUrl: link?.take ? mixUrlByPass.get(String(link.take).split("_")[0]) ?? null : null,
        takeOffset:
          link && num(link.take_start_s) != null ? (num(link.take_start_s) as number) - (num(link.start_s) ?? fs) : null,
      },
      take: (link?.take as string | null | undefined) ?? null,
      // Wall-clock time the bounce's 0:00 fell at during this pass.
      zero: start == null ? null : start - offset,
      r2: String(clip.proxy_r2_key ?? clip.r2_key),
    });
  }
  // A clip with a rejected link is hidden.
  const visible = pending.filter((p) => {
    const ls = linksByClip.get(p.angle.clipId) ?? [];
    return !(ls.length > 0 && ls.every((l) => l.status === "rejected"));
  });

  // 2) Group into takes: the Logic take when song ID recorded it; otherwise
  //    passes whose bounce 0:00 fell at the same wall-clock moment (all phones
  //    filmed the same pass), within 12 s of phone clock skew.
  const takes = new Map<string, MulticamTake>();
  const zeroOf = new Map<string, number[]>();
  const add = (key: string, label: string | null, p: Pending) => {
    let t = takes.get(key);
    if (!t) {
      t = { key, label, startsAt: null, songIn: p.angle.songIn, songOut: p.angle.songOut, angles: [] };
      takes.set(key, t);
    }
    t.angles.push(p.angle);
    t.songIn = Math.min(t.songIn, p.angle.songIn);
    t.songOut = Math.max(t.songOut, p.angle.songOut);
    if (p.zero != null) zeroOf.set(key, [...(zeroOf.get(key) ?? []), p.zero]);
  };
  for (const p of visible.filter((x) => x.take)) add(p.take!, `Take ${p.take}`, p);
  for (const p of visible.filter((x) => !x.take)) {
    if (p.zero != null) {
      const hit = [...zeroOf.entries()].find(([, zs]) => zs.some((z) => Math.abs(z - p.zero!) < 12));
      if (hit) { add(hit[0], takes.get(hit[0])!.label, p); continue; }
      add(`t${Math.round(p.zero)}`, null, p);
    } else {
      add(`clip-${p.angle.id}`, null, p);
    }
  }
  for (const [k, t] of takes) {
    const zs = zeroOf.get(k);
    t.startsAt = zs?.length ? Math.round(Math.min(...zs) * 1000) : null;
  }

  const signs = visible.map((p) =>
    presignDownload(p.r2, 3 * 3600).then((u) => { p.angle.url = u; }, () => {}),
  );
  const masterUrl = m.r2_key ? presignDownload(m.r2_key, 3 * 3600).catch(() => null) : Promise.resolve(null);
  await Promise.all(signs);

  const sorted = [...takes.values()]
    .map((t) => ({ ...t, angles: t.angles.sort((x, y) => x.phone.localeCompare(y.phone) || x.songIn - y.songIn) }))
    // Logic takes in take order, then the passes only known by time.
    .sort((x, y) =>
      Number(!x.label) - Number(!y.label) ||
      (x.label ? x.key.localeCompare(y.key, undefined, { numeric: true }) : (x.startsAt ?? Infinity) - (y.startsAt ?? Infinity)));

  return {
    id: song.id,
    title: song.title,
    master: { id: m.id, filename: m.filename, duration: num(m.duration_secs), url: await masterUrl },
    takes: sorted,
  };
}

/** Songs that have a master bounce and at least one synced video, for /catalog. */
export async function multicamCounts(supabase: SupabaseClient, catalogSongId?: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  let q = supabase
    .from("songs")
    .select("catalog_song_id, clip_alignments(id)")
    .eq("kind", "master")
    .eq("status", "ready")
    .eq("clip_alignments.status", "ready")
    .not("catalog_song_id", "is", null);
  if (catalogSongId) q = q.eq("catalog_song_id", catalogSongId);
  const { data } = await q;
  for (const r of (data ?? []) as Row[]) {
    const n = Array.isArray(r.clip_alignments) ? r.clip_alignments.length : 0;
    if (n > 0) out.set(String(r.catalog_song_id), (out.get(String(r.catalog_song_id)) ?? 0) + n);
  }
  return out;
}
