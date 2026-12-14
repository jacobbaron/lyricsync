import type { SupabaseClient } from "@supabase/supabase-js";

// Library browser (roadmap E6 search + E8 UI): one in-memory index over every
// clip the caller can see, with its tags (clip_tags, see the E5
// tags_librarian migration), catalog songs (clip_songs) and project. The
// library is ~100s of clips, so loading it whole and filtering in JS is both
// simpler and faster than a query per facet. Revisit past ~5k clips.
//
// Status rules (docs/librarian.md): the librarian's tags go live as
// status='approved' (source='agent', reviewed_at null = "not yet seen") and
// are shown by default; 'proposed' means the librarian asked a person to
// settle it, shown only with includeProposed; 'rejected' never. Tags with
// status merged/archived are hidden.
// Songs follow the same rule (clip_songs confirmed vs proposed).

export type TagKind =
  | "topic" | "activity" | "video_type" | "person" | "pet" | "place" | "brand" | "flag" | "custom" | "session";

export interface TagNode {
  id: string;
  name: string;
  kind: TagKind;
  parent_id: string | null;
  status: string;
  definition: string | null;
  aliases: string[];
}

export interface ClipTagRef {
  tag_id: string;
  status: "approved" | "proposed";
  start_s: number | null;
  end_s: number | null;
  note: string | null;
  /** Agent-written and live but no person has looked at it yet. */
  unreviewed: boolean;
}

export interface ClipSongRef {
  song_id: string;
  title: string;
  status: "confirmed" | "proposed";
  section: string | null;
}

export interface LibraryClip {
  id: string;
  filename: string;
  project_id: string;
  project_name: string;
  duration_secs: number | null;
  recorded_at: string | null;
  created_at: string;
  visual_description: string | null;
  tags: ClipTagRef[];
  songs: ClipSongRef[];
}

export interface LibraryIndex {
  clips: LibraryClip[];
  tags: TagNode[];
  songs: { id: string; title: string; aliases: string[] }[];
  projects: { id: string; name: string }[];
  tagsAvailable: boolean;
  warnings: string[];
}

// PostgREST error when a table isn't there yet (tags migration not merged).
function isMissingTable(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  return err.code === "42P01" || err.code === "PGRST205" || /does not exist|schema cache/i.test(err.message ?? "");
}

export async function loadLibraryIndex(supabase: SupabaseClient): Promise<LibraryIndex> {
  const warnings: string[] = [];
  const [clipsRes, projectsRes, songsRes, clipSongsRes, tagsRes, clipTagsRes] = await Promise.all([
    supabase
      .from("clips")
      .select("id, filename, project_id, duration_secs, recorded_at, created_at, visual_description")
      .limit(10000),
    supabase.from("projects").select("id, name").limit(10000),
    supabase.from("catalog_songs").select("id, title, aliases").limit(10000),
    supabase
      .from("clip_songs")
      .select("clip_id, song_id, status, section")
      .neq("status", "rejected")
      .limit(50000),
    supabase
      .from("tags")
      .select("id, name, kind, parent_id, status, definition, aliases")
      .in("status", ["active", "proposed"])
      .limit(10000),
    supabase
      .from("clip_tags")
      .select("clip_id, tag_id, status, start_s, end_s, note, source, reviewed_at")
      .neq("status", "rejected")
      .limit(100000),
  ]);

  if (clipsRes.error) throw new Error(clipsRes.error.message);
  if (projectsRes.error) throw new Error(projectsRes.error.message);
  if (songsRes.error) warnings.push(`songs: ${songsRes.error.message}`);
  if (clipSongsRes.error) warnings.push(`clip_songs: ${clipSongsRes.error.message}`);

  let tagsAvailable = true;
  if (tagsRes.error || clipTagsRes.error) {
    tagsAvailable = false;
    const err = tagsRes.error ?? clipTagsRes.error;
    if (!isMissingTable(err)) warnings.push(`tags: ${err?.message}`);
  }

  const projects = (projectsRes.data ?? []) as { id: string; name: string }[];
  const projectName = new Map(projects.map((p) => [p.id, p.name]));
  const songs = ((songsRes.data ?? []) as { id: string; title: string; aliases: string[] | null }[]).map(
    (s) => ({ id: s.id, title: s.title, aliases: s.aliases ?? [] }),
  );
  const songTitle = new Map(songs.map((s) => [s.id, s.title]));

  const clipSongs = new Map<string, ClipSongRef[]>();
  for (const r of (clipSongsRes.data ?? []) as {
    clip_id: string; song_id: string; status: string; section: string | null;
  }[]) {
    const list = clipSongs.get(r.clip_id) ?? [];
    // One chip per song per clip; confirmed wins over proposed.
    const existing = list.find((x) => x.song_id === r.song_id);
    const status = r.status === "confirmed" ? "confirmed" : "proposed";
    if (existing) {
      if (status === "confirmed") existing.status = "confirmed";
    } else {
      list.push({ song_id: r.song_id, title: songTitle.get(r.song_id) ?? "Unknown song", status, section: r.section });
    }
    clipSongs.set(r.clip_id, list);
  }

  const tags: TagNode[] = tagsAvailable
    ? ((tagsRes.data ?? []) as (TagNode & { aliases: string[] | null })[]).map((t) => ({
        ...t,
        aliases: t.aliases ?? [],
      }))
    : [];
  const tagIds = new Set(tags.map((t) => t.id));
  const clipTags = new Map<string, ClipTagRef[]>();
  if (tagsAvailable) {
    for (const r of (clipTagsRes.data ?? []) as (Omit<ClipTagRef, "unreviewed"> & {
      clip_id: string; source: string | null; reviewed_at: string | null;
    })[]) {
      if (!tagIds.has(r.tag_id)) continue; // merged/archived tag
      const list = clipTags.get(r.clip_id) ?? [];
      list.push({
        tag_id: r.tag_id,
        status: r.status === "approved" ? "approved" : "proposed",
        start_s: r.start_s,
        end_s: r.end_s,
        note: r.note,
        unreviewed: r.source === "agent" && !r.reviewed_at,
      });
      clipTags.set(r.clip_id, list);
    }
  }

  const clips: LibraryClip[] = ((clipsRes.data ?? []) as Omit<LibraryClip, "tags" | "songs" | "project_name">[]).map(
    (c) => ({
      ...c,
      project_name: projectName.get(c.project_id) ?? "",
      tags: clipTags.get(c.id) ?? [],
      songs: clipSongs.get(c.id) ?? [],
    }),
  );

  return { clips, tags, songs, projects, tagsAvailable, warnings };
}

// ── filtering ────────────────────────────────────────────────────────────────

export type SortKey = "relevance" | "newest" | "oldest" | "longest" | "shortest" | "name";

export interface BrowseFilters {
  tagIds: string[];      // AND across tags; a tag matches its descendants too
  songIds: string[];     // AND
  projectIds: string[];  // OR (a clip is in exactly one project)
  includeProposed: boolean;
  q: string;
  since?: string | null;
  until?: string | null;
  minDuration?: number | null;
  maxDuration?: number | null;
  sort: SortKey;
}

export interface TextMatch {
  kind: string;          // transcript | visual_description | highlight | tag | song | filename | project
  snippet: string;
  timestamp: number | null;
  score: number;
}

export interface FacetCount {
  id: string;
  approved: number;      // clips in the current result set with an approved use
  proposed: number;      // ... with only proposed uses
}

export interface BrowseResult {
  clips: (LibraryClip & { match: TextMatch | null })[];
  total: number;
  facets: { tags: FacetCount[]; songs: FacetCount[]; projects: FacetCount[] };
}

/** tag id → itself plus every descendant id. */
export function descendantsMap(tags: TagNode[]): Map<string, Set<string>> {
  const children = new Map<string, string[]>();
  for (const t of tags) {
    if (!t.parent_id) continue;
    children.set(t.parent_id, [...(children.get(t.parent_id) ?? []), t.id]);
  }
  const out = new Map<string, Set<string>>();
  const walk = (id: string, seen: Set<string>) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const c of children.get(id) ?? []) walk(c, seen);
  };
  for (const t of tags) {
    const s = new Set<string>();
    walk(t.id, s);
    out.set(t.id, s);
  }
  return out;
}

/** tag id → itself plus every ancestor id (for rolling counts up the tree). */
function ancestorsMap(tags: TagNode[]): Map<string, string[]> {
  const byId = new Map(tags.map((t) => [t.id, t]));
  const out = new Map<string, string[]>();
  for (const t of tags) {
    const chain: string[] = [];
    let cur: TagNode | undefined = t;
    while (cur && !chain.includes(cur.id)) {
      chain.push(cur.id);
      cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
    }
    out.set(t.id, chain);
  }
  return out;
}

function norm(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
}

/**
 * Cheap metadata text match (tag names/aliases, song titles, filename,
 * project). Transcript / visual matches come from search_library_fts and are
 * merged in by the caller via `ftsMatches`.
 */
function metadataMatch(
  clip: LibraryClip,
  terms: string[],
  tagById: Map<string, TagNode>,
  visibleTags: ClipTagRef[],
  visibleSongs: ClipSongRef[],
): TextMatch | null {
  if (!terms.length) return null;
  let best: TextMatch | null = null;
  const consider = (kind: string, text: string, score: number, timestamp: number | null = null) => {
    const t = norm(text);
    const hit = terms.filter((term) => t.includes(term)).length;
    if (!hit) return;
    const s = score * (hit / terms.length);
    if (!best || s > best.score) best = { kind, snippet: text, timestamp, score: s };
  };
  for (const ref of visibleTags) {
    const tag = tagById.get(ref.tag_id);
    if (!tag) continue;
    // Match the tag's name only: a clip tag's note is the tagger's working
    // note (e.g. "Jacob: whole batch is ...") and is never shown as a snippet.
    consider("tag", tag.name, 3, ref.start_s);
    for (const a of tag.aliases) consider("tag", `${tag.name} (${a})`, 2.5, ref.start_s);
  }
  for (const s of visibleSongs) consider("song", s.title, 3);
  consider("project", clip.project_name, 1.5);
  consider("filename", clip.filename, 1);
  return best;
}

export function browse(
  index: LibraryIndex,
  f: BrowseFilters,
  ftsMatches: Map<string, TextMatch> = new Map(),
): BrowseResult {
  const tagById = new Map(index.tags.map((t) => [t.id, t]));
  const desc = descendantsMap(index.tags);
  const anc = ancestorsMap(index.tags);
  const terms = norm(f.q).split(/\s+/).filter((t) => t.length > 1);
  const sinceMs = f.since ? Date.parse(f.since) : NaN;
  const untilMs = f.until ? Date.parse(f.until) : NaN;

  type Row = LibraryClip & { match: TextMatch | null };
  const rows: Row[] = [];

  for (const clip of index.clips) {
    const visibleTags = clip.tags.filter((t) => f.includeProposed || t.status === "approved");
    const visibleSongs = clip.songs.filter((s) => f.includeProposed || s.status === "confirmed");

    if (f.projectIds.length && !f.projectIds.includes(clip.project_id)) continue;
    if (f.songIds.some((sid) => !visibleSongs.some((s) => s.song_id === sid))) continue;
    if (
      f.tagIds.some((tid) => {
        const ok = desc.get(tid) ?? new Set([tid]);
        return !visibleTags.some((t) => ok.has(t.tag_id));
      })
    )
      continue;

    const when = Date.parse(clip.recorded_at ?? clip.created_at);
    if (!Number.isNaN(sinceMs) && !(when >= sinceMs)) continue;
    if (!Number.isNaN(untilMs) && !(when <= untilMs)) continue;
    if (f.minDuration != null && !((clip.duration_secs ?? -1) >= f.minDuration)) continue;
    if (f.maxDuration != null && !((clip.duration_secs ?? Infinity) <= f.maxDuration)) continue;

    let match: TextMatch | null = null;
    if (terms.length) {
      const meta = metadataMatch(clip, terms, tagById, visibleTags, visibleSongs);
      const fts = ftsMatches.get(clip.id) ?? null;
      match = meta && (!fts || meta.score >= fts.score) ? meta : fts;
      if (!match) continue;
    }

    rows.push({ ...clip, tags: visibleTags, songs: visibleSongs, match });
  }

  const time = (c: LibraryClip) => Date.parse(c.recorded_at ?? c.created_at) || 0;
  const sort = f.sort === "relevance" && !terms.length ? "newest" : f.sort;
  rows.sort((a, b) => {
    switch (sort) {
      case "relevance":
        return (b.match?.score ?? 0) - (a.match?.score ?? 0) || time(b) - time(a);
      case "oldest":
        return time(a) - time(b);
      case "longest":
        return (b.duration_secs ?? 0) - (a.duration_secs ?? 0);
      case "shortest":
        return (a.duration_secs ?? Infinity) - (b.duration_secs ?? Infinity);
      case "name":
        return a.filename.localeCompare(b.filename, undefined, { numeric: true });
      default:
        return time(b) - time(a);
    }
  });

  // Facets over the filtered set. A clip counts toward a tag (and every
  // ancestor) once; "approved" if any of its uses there is approved.
  const tagCounts = new Map<string, FacetCount>();
  const songCounts = new Map<string, FacetCount>();
  const projectCounts = new Map<string, FacetCount>();
  const bump = (m: Map<string, FacetCount>, id: string, approved: boolean) => {
    const c = m.get(id) ?? { id, approved: 0, proposed: 0 };
    if (approved) c.approved++;
    else c.proposed++;
    m.set(id, c);
  };
  for (const r of rows) {
    const perTag = new Map<string, boolean>();
    for (const t of r.tags) {
      for (const a of anc.get(t.tag_id) ?? [t.tag_id]) {
        perTag.set(a, (perTag.get(a) ?? false) || t.status === "approved");
      }
    }
    for (const [id, approved] of perTag) bump(tagCounts, id, approved);
    for (const s of r.songs) bump(songCounts, s.song_id, s.status === "confirmed");
    bump(projectCounts, r.project_id, true);
  }

  return {
    clips: rows,
    total: rows.length,
    facets: {
      tags: [...tagCounts.values()],
      songs: [...songCounts.values()],
      projects: [...projectCounts.values()],
    },
  };
}
