import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth/resolve";
import { clipContexts, libraryContext, loadLibrary, loadTags, queueClipIds } from "@/lib/librarian/context";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── GET /api/librarian/queue ────────────────────────────────────────────────
// New clips the librarian hasn't covered yet, each with the full context it
// tags from (transcript lines, visual summary + beats, session neighbours,
// lyric matches, current tags), plus the library's taxonomy, song catalog and
// recent human corrections.
//   ?backlog=1        include clips from before the librarian started
//   ?limit=N          max clips (default 25)
//   ?clip_ids=a,b     exactly these clips (e.g. a re-run)
//   ?library_id=…     (default: caller's oldest library)
// Empty `clips` = nothing new today.
async function handleGET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { supabase } = auth;
  const url = new URL(request.url);
  try {
    const library = await loadLibrary(supabase, url.searchParams.get("library_id"));
    if (!library) return NextResponse.json({ error: "No library" }, { status: 404 });
    const clipIds = (url.searchParams.get("clip_ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 25) || 25, 1), 100);
    const { ids, waiting_for_transcript } = await queueClipIds(supabase, library, {
      backlog: url.searchParams.get("backlog") === "1",
      limit,
      clipIds,
    });
    const tags = await loadTags(supabase, library.id);
    const [ctx, clips] = await Promise.all([
      libraryContext(supabase, library, tags),
      clipContexts(supabase, library.id, ids, tags),
    ]);
    return NextResponse.json({ ...ctx, waiting_for_transcript, clips });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

export const GET = withUsage("/api/librarian/queue", "GET", handleGET);
