import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth/resolve";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── POST /api/catalog/songs/[id]/audio ──────────────────────────────────────
// Link an already-uploaded audio file (a `songs` row, e.g. from a project's
// "Upload song / audio master") to this catalog song, and say what it is.
const Body = z.object({
  song_file_id: z.string().uuid(),
  kind: z.enum(["master", "demo", "practice", "stem", "reference"]),
  stem_type: z.string().trim().max(60).nullable().optional(),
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

  const { data, error } = await auth.supabase
    .from("songs")
    .update({
      catalog_song_id: id,
      kind: parsed.data.kind,
      stem_type: parsed.data.stem_type ?? null,
    })
    .eq("id", parsed.data.song_file_id)
    .select("id, filename, kind, stem_type")
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Audio file not found" }, { status: 404 });
  return NextResponse.json({ audio: data });
}

export const POST = withUsage("/api/catalog/songs/[id]/audio", "POST", handlePOST);
