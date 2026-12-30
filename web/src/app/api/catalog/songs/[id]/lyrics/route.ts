import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth/resolve";
import { addLyricSheet } from "@/lib/catalog/data";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── GET /api/catalog/songs/[id]/lyrics ──────────────────────────────────────
// Every lyric version, newest first. `is_current` marks the one in use.
async function handleGET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data, error } = await auth.supabase
    .from("lyric_sheets")
    .select("id, version, raw_text, lines, sung_text, source, created_by, created_at, is_current")
    .eq("song_id", id)
    .order("version", { ascending: false });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ versions: data ?? [] });
}

// ── POST /api/catalog/songs/[id]/lyrics ─────────────────────────────────────
// Save a new version (raw text exactly as written: chords, singer tags and
// notes are fine) and make it current. Returns the parsed lines.
const Body = z.object({
  raw_text: z.string().min(1).max(50000),
  source: z.enum(["human", "transcript_draft", "agent"]).optional(),
});

async function handlePOST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request body", issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: song } = await auth.supabase
    .from("catalog_songs")
    .select("id")
    .eq("id", id)
    .maybeSingle();
  if (!song) return NextResponse.json({ error: "Song not found" }, { status: 404 });

  try {
    const sheet = await addLyricSheet(auth.supabase, id, parsed.data.raw_text, {
      source: parsed.data.source,
      createdBy: auth.ownerEmail,
    });
    return NextResponse.json({ lyrics: sheet }, { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

export const GET = withUsage("/api/catalog/songs/[id]/lyrics", "GET", handleGET);
export const POST = withUsage("/api/catalog/songs/[id]/lyrics", "POST", handlePOST);
