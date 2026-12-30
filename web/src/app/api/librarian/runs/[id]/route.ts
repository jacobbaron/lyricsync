import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth/resolve";
import { loadTags, pathOf } from "@/lib/librarian/tags";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── GET /api/librarian/runs/{id} ────────────────────────────────────────────
// One run with everything it proposed, grouped by clip, with current status.
async function handleGET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { supabase } = auth;

  const { data: run, error } = await supabase.from("librarian_runs").select("*").eq("id", id).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!run) return NextResponse.json({ error: "Run not found" }, { status: 404 });

  const [tagRows, songRows, clips, tags] = await Promise.all([
    supabase
      .from("clip_tags")
      .select("id, clip_id, tag_id, start_s, end_s, note, status, confidence, evidence")
      .eq("run_id", id)
      .order("start_s", { ascending: true, nullsFirst: true }),
    supabase
      .from("clip_songs")
      .select("id, clip_id, song_id, method, confidence, evidence, status, catalog_songs(title)")
      .eq("run_id", id),
    supabase.from("clips").select("id, filename, recorded_at, duration_secs, projects(name)").in("id", run.clip_ids ?? []),
    loadTags(supabase, run.library_id),
  ]);
  const byId = new Map(tags.map((t) => [t.id, t]));
  const out = (clips.data ?? []).map((c) => {
    const p = (Array.isArray(c.projects) ? c.projects[0] : c.projects) as { name: string } | null;
    return {
      clip_id: c.id,
      filename: c.filename,
      project: p?.name ?? null,
      recorded_at: c.recorded_at,
      duration_secs: c.duration_secs,
      tags: (tagRows.data ?? [])
        .filter((t) => t.clip_id === c.id)
        .map((t) => {
          const tag = byId.get(t.tag_id);
          return { ...t, path: tag ? pathOf(tag, byId) : null, new_tag: tag?.status === "proposed" };
        }),
      songs: (songRows.data ?? [])
        .filter((s) => s.clip_id === c.id)
        .map((s) => {
          const cs = (Array.isArray(s.catalog_songs) ? s.catalog_songs[0] : s.catalog_songs) as { title: string } | null;
          return { id: s.id, song_id: s.song_id, title: cs?.title ?? null, method: s.method, confidence: s.confidence, evidence: s.evidence, status: s.status };
        }),
    };
  });
  return NextResponse.json({ run, clips: out });
}

export const GET = withUsage("/api/librarian/runs/[id]", "GET", handleGET);
