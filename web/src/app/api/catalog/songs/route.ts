import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth/resolve";
import {
  SONG_STATUSES,
  addLyricSheet,
  defaultLibraryId,
  listCatalogSongs,
} from "@/lib/catalog/data";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── GET /api/catalog/songs ──────────────────────────────────────────────────
// Every song in the caller's libraries, with whether it has lyrics and how
// many audio files and clips are linked.
async function handleGET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const songs = await listCatalogSongs(auth.supabase);
    return NextResponse.json({ songs });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

// ── POST /api/catalog/songs ─────────────────────────────────────────────────
// Add a song to the catalog (default library unless library_id is given).
// Optional `lyrics` stores version 1 of its lyric sheet.
const Body = z.object({
  title: z.string().trim().min(1).max(300),
  library_id: z.string().uuid().optional(),
  aliases: z.array(z.string().trim().min(1).max(300)).max(20).optional(),
  album: z.string().trim().max(300).nullable().optional(),
  status: z.enum(SONG_STATUSES).optional(),
  bpm: z.number().positive().max(400).nullable().optional(),
  musical_key: z.string().trim().max(40).nullable().optional(),
  notes: z.string().max(5000).nullable().optional(),
  lyrics: z.string().max(50000).optional(),
});

async function handlePOST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request body", issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { supabase, ownerEmail } = auth;

  const libraryId = parsed.data.library_id ?? (await defaultLibraryId(supabase));
  if (!libraryId) return NextResponse.json({ error: "No library" }, { status: 404 });

  const { lyrics, library_id: _ignored, ...fields } = parsed.data;
  void _ignored;
  const { data: song, error } = await supabase
    .from("catalog_songs")
    .insert({ ...fields, library_id: libraryId })
    .select("id, title")
    .single();
  if (error) {
    const status = error.code === "23505" ? 409 : 500;
    return NextResponse.json({ error: error.message }, { status });
  }

  let lyricSheet = null;
  if (lyrics && lyrics.trim()) {
    try {
      lyricSheet = await addLyricSheet(supabase, song.id, lyrics, { createdBy: ownerEmail });
    } catch (err) {
      return NextResponse.json(
        { song, error: `Song created, lyrics failed: ${(err as Error).message}` },
        { status: 500 },
      );
    }
  }
  return NextResponse.json({ song, lyrics: lyricSheet }, { status: 201 });
}

export const GET = withUsage("/api/catalog/songs", "GET", handleGET);
export const POST = withUsage("/api/catalog/songs", "POST", handlePOST);
