import type { SupabaseClient } from "@supabase/supabase-js";
import { parseLyricSheet, type LyricLine } from "./lyrics";

// Shared reads/writes for the song catalog, used by both the REST routes and
// the /catalog pages. Every call goes through an RLS-scoped client, so a caller
// only ever sees catalogs of libraries they're a member of.

export const SONG_STATUSES = ["idea", "demo", "tracking", "mixing", "released"] as const;
export type SongStatus = (typeof SONG_STATUSES)[number];

export interface CatalogSongSummary {
  id: string;
  title: string;
  aliases: string[];
  album: string | null;
  status: SongStatus;
  bpm: number | null;
  musical_key: string | null;
  has_lyrics: boolean;
  audio_count: number;
  clip_count: number;
}

export interface CatalogSongDetail extends CatalogSongSummary {
  notes: string | null;
  library_id: string;
  lyrics: {
    id: string;
    version: number;
    raw_text: string;
    lines: LyricLine[];
    sung_text: string;
    source: string;
    created_by: string | null;
    created_at: string;
  } | null;
  lyric_versions: number;
  audio: Array<{
    id: string;
    filename: string | null;
    kind: string;
    stem_type: string | null;
    duration_secs: number | null;
    r2_key: string | null;
    project_id: string | null;
  }>;
  clips: Array<{
    id: string;
    clip_id: string;
    filename: string | null;
    project_id: string | null;
    project_name: string | null;
    recorded_at: string | null;
    duration_secs: number | null;
    start_s: number | null;
    end_s: number | null;
    section: string | null;
    method: string;
    confidence: number | null;
    evidence: string | null;
    status: string;
  }>;
}

// The caller's default library: the oldest one they belong to.
export async function defaultLibraryId(supabase: SupabaseClient): Promise<string | null> {
  const { data } = await supabase
    .from("libraries")
    .select("id")
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(1)
    .maybeSingle();
  return data?.id ?? null;
}

export async function listCatalogSongs(supabase: SupabaseClient): Promise<CatalogSongSummary[]> {
  const { data, error } = await supabase
    .from("catalog_songs")
    .select(
      "id, title, aliases, album, status, bpm, musical_key, lyric_sheets(id, is_current), songs(id), clip_songs(id, status)",
    )
    .order("album", { ascending: true, nullsFirst: false })
    .order("title", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []).map((s) => ({
    id: s.id,
    title: s.title,
    aliases: s.aliases ?? [],
    album: s.album,
    status: s.status,
    bpm: s.bpm,
    musical_key: s.musical_key,
    has_lyrics: (s.lyric_sheets ?? []).some((l: { is_current: boolean }) => l.is_current),
    audio_count: (s.songs ?? []).length,
    clip_count: (s.clip_songs ?? []).filter((c: { status: string }) => c.status !== "rejected").length,
  }));
}

export async function getCatalogSong(
  supabase: SupabaseClient,
  id: string,
): Promise<CatalogSongDetail | null> {
  const { data: s, error } = await supabase
    .from("catalog_songs")
    .select("id, library_id, title, aliases, album, status, bpm, musical_key, notes")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!s) return null;

  const [sheets, audio, links] = await Promise.all([
    supabase
      .from("lyric_sheets")
      .select("id, version, raw_text, lines, sung_text, source, created_by, created_at, is_current")
      .eq("song_id", id)
      .order("version", { ascending: false }),
    supabase
      .from("songs")
      .select("id, filename, kind, stem_type, duration_secs, r2_key, project_id")
      .eq("catalog_song_id", id)
      .order("created_at", { ascending: true }),
    supabase
      .from("clip_songs")
      .select(
        "id, clip_id, start_s, end_s, section, method, confidence, evidence, status, clips(filename, project_id, recorded_at, duration_secs, projects(name))",
      )
      .eq("song_id", id)
      .neq("status", "rejected"),
  ]);
  if (sheets.error) throw new Error(sheets.error.message);
  if (audio.error) throw new Error(audio.error.message);
  if (links.error) throw new Error(links.error.message);

  const current = (sheets.data ?? []).find((x) => x.is_current) ?? null;
  const clips = (links.data ?? [])
    .map((l) => {
      const c = (Array.isArray(l.clips) ? l.clips[0] : l.clips) as
        | { filename: string | null; project_id: string | null; recorded_at: string | null; duration_secs: number | null; projects: { name: string } | { name: string }[] | null }
        | null;
      const p = c?.projects ? (Array.isArray(c.projects) ? c.projects[0] : c.projects) : null;
      return {
        id: l.id,
        clip_id: l.clip_id,
        filename: c?.filename ?? null,
        project_id: c?.project_id ?? null,
        project_name: p?.name ?? null,
        recorded_at: c?.recorded_at ?? null,
        duration_secs: c?.duration_secs ?? null,
        start_s: l.start_s,
        end_s: l.end_s,
        section: l.section,
        method: l.method,
        confidence: l.confidence,
        evidence: l.evidence,
        status: l.status,
      };
    })
    .sort((a, b) => (a.recorded_at ?? "").localeCompare(b.recorded_at ?? ""));

  return {
    id: s.id,
    library_id: s.library_id,
    title: s.title,
    aliases: s.aliases ?? [],
    album: s.album,
    status: s.status,
    bpm: s.bpm,
    musical_key: s.musical_key,
    notes: s.notes,
    has_lyrics: !!current,
    audio_count: (audio.data ?? []).length,
    clip_count: clips.length,
    lyrics: current
      ? {
          id: current.id,
          version: current.version,
          raw_text: current.raw_text,
          lines: current.lines as LyricLine[],
          sung_text: current.sung_text,
          source: current.source,
          created_by: current.created_by,
          created_at: current.created_at,
        }
      : null,
    lyric_versions: (sheets.data ?? []).length,
    audio: audio.data ?? [],
    clips,
  };
}

// Store a new lyric version and make it current. Earlier versions are kept.
export async function addLyricSheet(
  supabase: SupabaseClient,
  songId: string,
  rawText: string,
  opts: { source?: string; createdBy?: string | null } = {},
) {
  const { lines, sungText } = parseLyricSheet(rawText);
  const { data: latest } = await supabase
    .from("lyric_sheets")
    .select("version")
    .eq("song_id", songId)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  const version = (latest?.version ?? 0) + 1;

  const { error: clearError } = await supabase
    .from("lyric_sheets")
    .update({ is_current: false })
    .eq("song_id", songId)
    .eq("is_current", true);
  if (clearError) throw new Error(clearError.message);

  const { data, error } = await supabase
    .from("lyric_sheets")
    .insert({
      song_id: songId,
      version,
      raw_text: rawText,
      lines,
      sung_text: sungText,
      source: opts.source ?? "human",
      created_by: opts.createdBy ?? null,
      is_current: true,
    })
    .select("id, version, lines, sung_text")
    .single();
  if (error) throw new Error(error.message);
  return data;
}

// The current lyric sheet's sung text, or null when the song has none.
export async function currentSungText(
  supabase: SupabaseClient,
  catalogSongId: string,
): Promise<string | null> {
  const { data } = await supabase
    .from("lyric_sheets")
    .select("sung_text")
    .eq("song_id", catalogSongId)
    .eq("is_current", true)
    .maybeSingle();
  return data?.sung_text?.trim() ? data.sung_text : null;
}
