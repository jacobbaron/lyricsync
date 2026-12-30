import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth/resolve";
import {
  browse,
  loadLibraryIndex,
  type BrowseFilters,
  type SortKey,
  type TextMatch,
} from "@/lib/library/browse";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── GET /api/library/clips ───────────────────────────────────────────────────
// The library browser's query endpoint (roadmap E6/E8). Returns every clip the
// caller can see that passes the filters, each with its tags, catalog songs and
// project, plus facet counts over the filtered set so the UI can show "how many
// clips would this narrow to".
//
//   tag=<id>        repeatable; AND. A tag also matches its descendants.
//   song=<id>       repeatable; AND (catalog_songs id).
//   project=<id>    repeatable; OR.
//   proposed=1      include the librarian's proposed (unapproved) tags/songs.
//   q=<text>        tag/song/project/filename match, plus transcript, visual
//                   summary and highlight full-text (search_library_fts).
//   since/until     ISO dates on recorded_at (falls back to created_at).
//   min_duration/max_duration  seconds.
//   sort            relevance | newest (default) | oldest | longest | shortest | name
//   include=index   also return {tags, songs, projects} so a client can draw
//                   the tag tree without a second request.

const SORTS: SortKey[] = ["relevance", "newest", "oldest", "longest", "shortest", "name"];

function list(sp: URLSearchParams, key: string): string[] {
  return sp
    .getAll(key)
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter(Boolean);
}

function num(v: string | null): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

async function handleGET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { supabase } = auth;

  const sp = new URL(request.url).searchParams;
  const q = (sp.get("q") ?? "").trim().slice(0, 200);
  const sortParam = sp.get("sort") as SortKey | null;
  const filters: BrowseFilters = {
    tagIds: list(sp, "tag"),
    songIds: list(sp, "song"),
    projectIds: list(sp, "project"),
    includeProposed: sp.get("proposed") === "1",
    q,
    since: sp.get("since"),
    until: sp.get("until"),
    minDuration: num(sp.get("min_duration")),
    maxDuration: num(sp.get("max_duration")),
    sort: sortParam && SORTS.includes(sortParam) ? sortParam : q ? "relevance" : "newest",
  };

  let index;
  try {
    index = await loadLibraryIndex(supabase);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }

  // Transcript / visual full-text: best row per clip.
  const fts = new Map<string, TextMatch>();
  const warnings = [...index.warnings];
  if (q) {
    const { data, error } = await supabase.rpc("search_library_fts", { p_query: q, p_limit: 500 });
    if (error) {
      warnings.push(`full-text: ${error.message}`);
    } else {
      for (const r of (data ?? []) as {
        clip_id: string; kind: string; timestamp: number | null; snippet: string; score: number;
      }[]) {
        // Metadata hits score 1–3; put transcript/visual text in the same range
        // so a spoken mention ranks near a tag hit and above a filename hit.
        const score = 2 + Math.min(1, r.score);
        const prev = fts.get(r.clip_id);
        if (!prev || score > prev.score) {
          fts.set(r.clip_id, { kind: r.kind, snippet: r.snippet, timestamp: r.timestamp, score });
        }
      }
    }
  }

  const result = browse(index, filters, fts);
  const body: Record<string, unknown> = {
    ...result,
    tags_available: index.tagsAvailable,
    warnings: warnings.length ? warnings : undefined,
  };
  if (sp.get("include") === "index") {
    body.index = { tags: index.tags, songs: index.songs, projects: index.projects };
  }
  return NextResponse.json(body);
}

export const GET = withUsage("/api/library/clips", "GET", handleGET);
