import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth/resolve";
import { loadMulticamSong } from "@/lib/songs/multicam";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── GET /api/catalog/songs/[id]/angles ──────────────────────────────────────
// The multicam view's data: the song's master bounce (signed URL, ~3 h) and
// every synced phone video grouped by take, each with its offset onto the
// bounce (song_t = clip_t + offset) and a signed playback URL (the small
// proxy when one exists). See docs/multicam.md.
async function handleGET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const song = await loadMulticamSong(auth.supabase, id);
  if (!song) return NextResponse.json({ error: "Song not found" }, { status: 404 });
  return NextResponse.json({ song });
}

export const GET = withUsage("/api/catalog/songs/[id]/angles", "GET", handleGET);
