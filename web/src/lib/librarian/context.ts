import type { SupabaseClient } from "@supabase/supabase-js";
import { getObjectText } from "@/lib/r2/client";
import { loadTags, pathOf, type TagRow } from "./tags";

// Everything the librarian reads to tag a clip, in one bundle per clip, plus
// the library-wide context (taxonomy, song catalog, recent human corrections).
// The point is a context-rich pass: the agent sees the transcript, the visual
// summary and beats, the session (project + clips recorded around the same
// time) and lyric matches, not just a filename.

export interface TranscriptLine {
  start: number;
  end: number;
  text: string;
}

export interface SongCandidate {
  song_id: string;
  title: string;
  overlap: number; // share of the sheet's word-triplets heard in the clip
  method: "lyrics" | "mention";
}

export interface ClipContext {
  clip_id: string;
  filename: string;
  project: { id: string; name: string } | null;
  duration_secs: number | null;
  recorded_at: string | null;
  created_at: string;
  visual_summary: string | null;
  /** who wrote visual_summary: gemini | librarian | human */
  visual_summary_source: string | null;
  highlights: Array<{ time?: number; kind?: string; description?: string }>;
  transcript_engine: string | null;
  transcript_lines: TranscriptLine[];
  transcript_truncated: boolean;
  song_links: Array<{ song_id: string; title: string; status: string; method: string }>;
  song_candidates: SongCandidate[];
  session_neighbors: Array<{ clip_id: string; filename: string; recorded_at: string | null }>;
  current_tags: Array<{ path: string; status: string; start_s: number | null; end_s: number | null }>;
}

export interface LibraryContext {
  library: { id: string; name: string; librarian_since: string | null };
  taxonomy: Array<{ path: string; kind: string; status: string; definition: string | null; aliases: string[] }>;
  catalog: Array<{ id: string; title: string; aliases: string[]; album: string | null; has_lyrics: boolean }>;
  recent_corrections: Array<{ filename: string; tag: string; status: string; note: string | null }>;
}

// Statuses after which a clip has a transcript (or never will).
const READY_STATUSES = ["aligned", "transcribed", "ready", "done", "error"];
const MAX_LINES = 400; // ~ a 30-minute candid session at one line per ~5 s

function words(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function triplets(ws: string[]): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + 2 < ws.length; i++) out.add(`${ws[i]} ${ws[i + 1]} ${ws[i + 2]}`);
  return out;
}

// Transcript → timestamped lines. Prefers STT segments; falls back to
// grouping words on pauses (older transcripts only have words).
export function transcriptToLines(t: unknown): TranscriptLine[] {
  const tr = (t ?? {}) as {
    segments?: Array<{ start: number; end: number; text: string }>;
    words?: Array<{ word?: string; text?: string; start: number; end: number }>;
  };
  if (tr.segments?.length) {
    return tr.segments
      .filter((s) => (s.text ?? "").trim())
      .map((s) => ({ start: round(s.start), end: round(s.end), text: s.text.trim() }));
  }
  const ws = tr.words ?? [];
  const lines: TranscriptLine[] = [];
  let cur: TranscriptLine | null = null;
  for (const w of ws) {
    const text = (w.word ?? w.text ?? "").trim();
    if (!text) continue;
    if (!cur || w.start - cur.end > 1.2 || w.start - cur.start > 12) {
      if (cur) lines.push(cur);
      cur = { start: round(w.start), end: round(w.end), text };
    } else {
      cur.text += ` ${text}`;
      cur.end = round(w.end);
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

const round = (x: number) => Math.round((x ?? 0) * 10) / 10;

// Collapse runs of the same line (ASR loops like "It's Muggs y all" ×15) so
// they cost one line and read as what they are.
export function collapseRepeats(lines: TranscriptLine[]): TranscriptLine[] {
  const out: TranscriptLine[] = [];
  let count = 1;
  for (const l of lines) {
    const prev = out[out.length - 1];
    if (prev && prev.text.replace(/ \(×\d+\)$/, "").toLowerCase() === l.text.toLowerCase()) {
      count++;
      prev.end = l.end;
      prev.text = `${l.text} (×${count})`;
    } else {
      count = 1;
      out.push({ ...l });
    }
  }
  return out;
}

export function songCandidates(
  text: string,
  sheets: Array<{ song_id: string; title: string; aliases: string[]; sung_text: string }>,
): SongCandidate[] {
  const heard = triplets(words(text));
  const lower = ` ${words(text).join(" ")} `;
  const out: SongCandidate[] = [];
  for (const s of sheets) {
    const sheet = triplets(words(s.sung_text));
    let overlap = 0;
    if (sheet.size) {
      let hit = 0;
      for (const t of sheet) if (heard.has(t)) hit++;
      overlap = hit / sheet.size;
    }
    if (overlap >= 0.08) {
      out.push({ song_id: s.song_id, title: s.title, overlap: Math.round(overlap * 100) / 100, method: "lyrics" });
      continue;
    }
    // Someone says the title ("Dumper time", "one car ahead") — weaker signal.
    const names = [s.title, ...s.aliases].map((n) => words(n).join(" ")).filter((n) => n.length >= 4);
    if (names.some((n) => lower.includes(` ${n} `) || lower.includes(` ${n.replace(/^the /, "")} `))) {
      out.push({ song_id: s.song_id, title: s.title, overlap: Math.round(overlap * 100) / 100, method: "mention" });
    }
  }
  return out.sort((a, b) => b.overlap - a.overlap);
}

export async function loadLibrary(supabase: SupabaseClient, libraryId?: string | null) {
  let q = supabase.from("libraries").select("id, name, librarian_since").order("created_at").limit(1);
  if (libraryId) q = supabase.from("libraries").select("id, name, librarian_since").eq("id", libraryId).limit(1);
  const { data, error } = await q.maybeSingle();
  if (error) throw new Error(error.message);
  return data as { id: string; name: string; librarian_since: string | null } | null;
}

export async function libraryContext(
  supabase: SupabaseClient,
  library: { id: string; name: string; librarian_since: string | null },
  tags: TagRow[],
): Promise<LibraryContext> {
  const byId = new Map(tags.map((t) => [t.id, t]));
  const [songs, corrections] = await Promise.all([
    supabase
      .from("catalog_songs")
      .select("id, title, aliases, album, lyric_sheets(id, is_current)")
      .eq("library_id", library.id)
      .order("title"),
    supabase
      .from("clip_tags")
      .select("status, note, source, reviewed_at, tag_id, clips(filename)")
      .not("reviewed_at", "is", null)
      .order("reviewed_at", { ascending: false })
      .limit(40),
  ]);
  if (songs.error) throw new Error(songs.error.message);
  return {
    library,
    taxonomy: tags
      .filter((t) => t.status === "active" || t.status === "proposed")
      .map((t) => ({
        path: pathOf(t, byId),
        kind: t.kind,
        status: t.status,
        definition: t.definition,
        aliases: t.aliases ?? [],
      }))
      .sort((a, b) => a.path.localeCompare(b.path)),
    catalog: (songs.data ?? []).map((s) => ({
      id: s.id,
      title: s.title,
      aliases: s.aliases ?? [],
      album: s.album,
      has_lyrics: (s.lyric_sheets ?? []).some((l: { is_current: boolean }) => l.is_current),
    })),
    // Rejections and human-added tags teach the agent what you don't want.
    recent_corrections: (corrections.data ?? [])
      .filter((c) => c.status === "rejected" || c.source === "human")
      .map((c) => {
        const clip = (Array.isArray(c.clips) ? c.clips[0] : c.clips) as { filename: string } | null;
        const t = byId.get(c.tag_id);
        return {
          filename: clip?.filename ?? "?",
          tag: t ? pathOf(t, byId) : c.tag_id,
          status: c.status === "rejected" ? "rejected" : "added by a person",
          note: c.note,
        };
      }),
  };
}

// The clips waiting for the librarian. `backlog` includes clips created before
// the library's librarian_since (the pre-existing footage).
export async function queueClipIds(
  supabase: SupabaseClient,
  library: { id: string; librarian_since: string | null },
  opts: { backlog?: boolean; limit?: number; clipIds?: string[] },
): Promise<{ ids: string[]; waiting_for_transcript: number }> {
  if (opts.clipIds?.length) return { ids: opts.clipIds, waiting_for_transcript: 0 };
  let q = supabase
    .from("clips")
    .select("id, status, created_at")
    .eq("library_id", library.id)
    .is("librarian_reviewed_at", null)
    .order("created_at", { ascending: true })
    .limit(500);
  if (!opts.backlog && library.librarian_since) q = q.gte("created_at", library.librarian_since);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  const rows = data ?? [];
  const ready = rows.filter((r) => READY_STATUSES.includes(r.status));
  return {
    ids: ready.slice(0, opts.limit ?? 25).map((r) => r.id),
    waiting_for_transcript: rows.length - ready.length,
  };
}

export async function clipContexts(
  supabase: SupabaseClient,
  libraryId: string,
  clipIds: string[],
  tags: TagRow[],
): Promise<ClipContext[]> {
  if (!clipIds.length) return [];
  const byTagId = new Map(tags.map((t) => [t.id, t]));
  const [clipsRes, sheetsRes, visRes, linksRes, tagsRes] = await Promise.all([
    supabase
      .from("clips")
      .select("id, filename, project_id, duration_secs, recorded_at, created_at, visual_description, visual_description_source, transcript_r2_key, projects(id, name)")
      .in("id", clipIds),
    supabase
      .from("lyric_sheets")
      .select("song_id, sung_text, catalog_songs!inner(title, aliases, library_id)")
      .eq("is_current", true)
      .eq("catalog_songs.library_id", libraryId),
    supabase
      .from("visual_analyses")
      .select("clip_id, variant, result, created_at")
      .in("clip_id", clipIds)
      .eq("status", "done")
      .in("variant", ["v2", "with_transcript", "context"])
      .order("created_at", { ascending: false }),
    supabase
      .from("clip_songs")
      .select("clip_id, song_id, status, method, catalog_songs(title)")
      .in("clip_id", clipIds)
      .neq("status", "rejected"),
    supabase.from("clip_tags").select("clip_id, tag_id, status, start_s, end_s").in("clip_id", clipIds).neq("status", "rejected"),
  ]);
  if (clipsRes.error) throw new Error(clipsRes.error.message);

  const sheets = (sheetsRes.data ?? []).map((s) => {
    const cs = (Array.isArray(s.catalog_songs) ? s.catalog_songs[0] : s.catalog_songs) as { title: string; aliases: string[] };
    return { song_id: s.song_id, title: cs.title, aliases: cs.aliases ?? [], sung_text: s.sung_text ?? "" };
  });
  // Titles-only songs (no lyrics yet) still match by mention.
  const { data: allSongs } = await supabase.from("catalog_songs").select("id, title, aliases").eq("library_id", libraryId);
  for (const s of allSongs ?? []) {
    if (!sheets.some((x) => x.song_id === s.id)) sheets.push({ song_id: s.id, title: s.title, aliases: s.aliases ?? [], sung_text: "" });
  }

  const out: ClipContext[] = [];
  for (const c of clipsRes.data ?? []) {
    let lines: TranscriptLine[] = [];
    let engine: string | null = null;
    if (c.transcript_r2_key) {
      try {
        const t = JSON.parse(await getObjectText(c.transcript_r2_key));
        engine = t.engine ?? null;
        lines = collapseRepeats(transcriptToLines(t));
      } catch {
        /* missing transcript → empty */
      }
    }
    const fullText = lines.map((l) => l.text).join(" ");
    const vis = (visRes.data ?? []).filter((v) => v.clip_id === c.id);
    // v2 is the canonical analysis; older clips may only have the retired
    // with_transcript variant.
    const withT = (vis.find((v) => v.variant === "v2") ?? vis.find((v) => v.variant === "with_transcript"))?.result as { highlights?: ClipContext["highlights"] } | undefined;
    const project = (Array.isArray(c.projects) ? c.projects[0] : c.projects) as { id: string; name: string } | null;

    // Session: other clips recorded within 2 hours (other angles, same take).
    let neighbors: ClipContext["session_neighbors"] = [];
    if (c.recorded_at) {
      const t0 = new Date(c.recorded_at).getTime();
      const { data: nb } = await supabase
        .from("clips")
        .select("id, filename, recorded_at")
        .eq("library_id", libraryId)
        .neq("id", c.id)
        .gte("recorded_at", new Date(t0 - 2 * 3600e3).toISOString())
        .lte("recorded_at", new Date(t0 + 2 * 3600e3).toISOString())
        .limit(10);
      neighbors = (nb ?? []).map((n) => ({ clip_id: n.id, filename: n.filename, recorded_at: n.recorded_at }));
    }

    out.push({
      clip_id: c.id,
      filename: c.filename,
      project,
      duration_secs: c.duration_secs,
      recorded_at: c.recorded_at,
      created_at: c.created_at,
      visual_summary: c.visual_description,
      visual_summary_source: c.visual_description_source ?? null,
      highlights: (withT?.highlights ?? []).slice(0, 30).map((h) => ({ time: h.time, kind: h.kind, description: h.description })),
      transcript_engine: engine,
      transcript_lines: lines.slice(0, MAX_LINES),
      transcript_truncated: lines.length > MAX_LINES,
      song_links: (linksRes.data ?? [])
        .filter((l) => l.clip_id === c.id)
        .map((l) => {
          const cs = (Array.isArray(l.catalog_songs) ? l.catalog_songs[0] : l.catalog_songs) as { title: string } | null;
          return { song_id: l.song_id, title: cs?.title ?? "?", status: l.status, method: l.method };
        }),
      song_candidates: songCandidates(fullText, sheets),
      session_neighbors: neighbors,
      current_tags: (tagsRes.data ?? [])
        .filter((t) => t.clip_id === c.id)
        .map((t) => {
          const tag = byTagId.get(t.tag_id);
          return { path: tag ? pathOf(tag, byTagId) : t.tag_id, status: t.status, start_s: t.start_s, end_s: t.end_s };
        }),
    });
  }
  // Keep queue order.
  return clipIds.map((id) => out.find((o) => o.clip_id === id)).filter(Boolean) as ClipContext[];
}

export { loadTags };
