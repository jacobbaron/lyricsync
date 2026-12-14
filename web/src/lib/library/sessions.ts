import type { SupabaseClient } from "@supabase/supabase-js";

// Sessions (mobile redesign, phase 2). A session is one shoot or event, grouped
// by a tag of kind 'session' (see docs/librarian.md). Projects are shown beside
// them as covers too; both read through here so Home stays one query each.

export interface CoverClip {
  id: string;
  project_id: string;
  filename: string;
  duration_secs: number | null;
  recorded_at: string | null;
  created_at: string;
  /** Someone is tagged in it: makes a better cover than an empty room. */
  has_person?: boolean;
}

export interface SessionSummary {
  id: string;
  name: string;
  clips: CoverClip[];
  /** Earliest and latest capture time across its clips (null when no clip
   * carries a recording date; upload time would be misleading). */
  start: string | null;
  end: string | null;
  people: string[];
}

export interface SessionChip {
  id: string;
  name: string;
  kind: string;
  count: number;
}

const CLIP_COLS = "id, project_id, filename, duration_secs, recorded_at, created_at";

/** Clips flagged as noise never stand in for a session or project. */
const HIDDEN_FLAGS = new Set(["duplicate", "test clip"]);

export const when = (c: CoverClip) => c.recorded_at ?? c.created_at;
const byTime = (a: CoverClip, b: CoverClip) => when(a).localeCompare(when(b));

type TagJoin = { tag_id: string; status: string; tags: { name: string; kind: string } | null };
type ClipJoin = CoverClip & { clip_tags: TagJoin[] };

function liveTags(c: ClipJoin) {
  return (c.clip_tags ?? []).filter((t) => t.status === "approved" && t.tags);
}

function isHidden(c: ClipJoin) {
  return liveTags(c).some((t) => t.tags!.kind === "flag" && HIDDEN_FLAGS.has(t.tags!.name.toLowerCase()));
}

/** Every session that has live clips, most recent first. */
export async function listSessions(supabase: SupabaseClient): Promise<SessionSummary[]> {
  const { data: tags, error } = await supabase
    .from("tags")
    .select("id, name")
    .eq("kind", "session")
    .eq("status", "active");
  if (error) throw new Error(error.message);
  if (!tags?.length) return [];

  const { data: rows, error: e2 } = await supabase
    .from("clip_tags")
    .select(`tag_id, clips(${CLIP_COLS}, clip_tags(tag_id, status, tags(name, kind)))`)
    .in("tag_id", tags.map((t) => t.id))
    .eq("status", "approved");
  if (e2) throw new Error(e2.message);

  const byTag = new Map<string, ClipJoin[]>();
  for (const r of (rows ?? []) as unknown as { tag_id: string; clips: ClipJoin | null }[]) {
    if (!r.clips || isHidden(r.clips)) continue;
    byTag.set(r.tag_id, [...(byTag.get(r.tag_id) ?? []), r.clips]);
  }

  return tags
    .map((t) => {
      const clips = (byTag.get(t.id) ?? []).sort(byTime);
      const people = new Map<string, number>();
      for (const c of clips)
        for (const ct of liveTags(c))
          if (ct.tags!.kind === "person") people.set(ct.tags!.name, (people.get(ct.tags!.name) ?? 0) + 1);
      return {
        id: t.id,
        name: t.name,
        clips: clips.map(strip),
        ...shotRange(clips),
        people: [...people.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n),
      };
    })
    .filter((s) => s.clips.length > 0)
    .sort((a, b) => latest(b.clips).localeCompare(latest(a.clips)));
}

/** One session with its clips and the people/place/pet tags on them. */
export async function getSession(supabase: SupabaseClient, id: string) {
  const { data: tag } = await supabase
    .from("tags")
    .select("id, name, kind, definition")
    .eq("id", id)
    .maybeSingle();
  if (!tag) return null;

  const { data: rows, error } = await supabase
    .from("clip_tags")
    .select(`clips(${CLIP_COLS}, clip_tags(tag_id, status, tags(name, kind)))`)
    .eq("tag_id", id)
    .eq("status", "approved");
  if (error) throw new Error(error.message);

  const clips = ((rows ?? []) as unknown as { clips: ClipJoin | null }[])
    .map((r) => r.clips)
    .filter((c): c is ClipJoin => !!c && !isHidden(c))
    .sort(byTime);

  const chips = new Map<string, SessionChip>();
  for (const c of clips)
    for (const ct of liveTags(c)) {
      const kind = ct.tags!.kind;
      if (!["person", "pet", "place"].includes(kind) || ct.tag_id === id) continue;
      const cur = chips.get(ct.tag_id) ?? { id: ct.tag_id, name: ct.tags!.name, kind, count: 0 };
      cur.count++;
      chips.set(ct.tag_id, cur);
    }
  const order = { person: 0, pet: 1, place: 2 } as Record<string, number>;

  return {
    tag,
    clips: clips.map(strip),
    chips: [...chips.values()].sort((a, b) => order[a.kind] - order[b.kind] || b.count - a.count),
  };
}

function latest(clips: CoverClip[]) {
  return clips.reduce((m, c) => (when(c) > m ? when(c) : m), "");
}

function strip(c: ClipJoin): CoverClip {
  return {
    id: c.id,
    project_id: c.project_id,
    filename: c.filename,
    duration_secs: c.duration_secs,
    recorded_at: c.recorded_at,
    created_at: c.created_at,
    has_person: liveTags(c).some((t) => t.tags!.kind === "person"),
  };
}

/** Pick a cover: a clip from the middle of the shoot, past any short test takes. */
export function coverClip(clips: CoverClip[]): CoverClip | null {
  if (!clips.length) return null;
  const long = clips.filter((c) => (c.duration_secs ?? 0) >= 5);
  const withPeople = long.filter((c) => c.has_person);
  const pool = withPeople.length ? withPeople : long.length ? long : clips;
  return pool[Math.floor(pool.length / 2)];
}

export function shotRange(clips: CoverClip[]): { start: string | null; end: string | null } {
  const shot = clips.map((c) => c.recorded_at).filter((t): t is string => !!t).sort();
  return { start: shot[0] ?? null, end: shot[shot.length - 1] ?? null };
}

export function totalSecs(clips: CoverClip[]) {
  return clips.reduce((a, c) => a + (c.duration_secs ?? 0), 0);
}

export function fmtDuration(secs: number) {
  if (secs >= 3600) return `${Math.floor(secs / 3600)} h ${Math.round((secs % 3600) / 60)} m`;
  if (secs >= 60) return `${Math.round(secs / 60)} min`;
  return `${Math.round(secs)} s`;
}

export function fmtClock(secs: number | null) {
  if (!secs) return "";
  const m = Math.floor(secs / 60);
  return `${m}:${String(Math.round(secs % 60)).padStart(2, "0")}`;
}

export function fmtDay(iso: string | null, opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-US", { ...opts, timeZone: "America/New_York" });
}
