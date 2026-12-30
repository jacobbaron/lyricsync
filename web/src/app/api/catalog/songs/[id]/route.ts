import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth/resolve";
import { SONG_STATUSES, getCatalogSong } from "@/lib/catalog/data";
import { presignDownload } from "@/lib/r2/client";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── GET /api/catalog/songs/[id] ─────────────────────────────────────────────
// One song: current lyrics (raw + parsed lines + sung text), its audio files
// (with ~1h signed playback URLs) and the clips it's linked to.
async function handleGET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const song = await getCatalogSong(auth.supabase, id);
    if (!song) return NextResponse.json({ error: "Song not found" }, { status: 404 });
    const audio = await Promise.all(
      song.audio.map(async (a) => ({
        ...a,
        playback_url: a.r2_key ? await presignDownload(a.r2_key).catch(() => null) : null,
      })),
    );
    return NextResponse.json({ song: { ...song, audio } });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

// ── PATCH /api/catalog/songs/[id] ───────────────────────────────────────────
const Patch = z
  .object({
    title: z.string().trim().min(1).max(300),
    aliases: z.array(z.string().trim().min(1).max(300)).max(20),
    album: z.string().trim().max(300).nullable(),
    status: z.enum(SONG_STATUSES),
    bpm: z.number().positive().max(400).nullable(),
    musical_key: z.string().trim().max(40).nullable(),
    notes: z.string().max(5000).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

async function handlePATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const parsed = Patch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request body", issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data, error } = await auth.supabase
    .from("catalog_songs")
    .update({ ...parsed.data, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("id, title, aliases, album, status, bpm, musical_key, notes")
    .maybeSingle();
  if (error) {
    const status = error.code === "23505" ? 409 : 500;
    return NextResponse.json({ error: error.message }, { status });
  }
  if (!data) return NextResponse.json({ error: "Song not found" }, { status: 404 });
  return NextResponse.json({ song: data });
}

export const GET = withUsage("/api/catalog/songs/[id]", "GET", handleGET);
export const PATCH = withUsage("/api/catalog/songs/[id]", "PATCH", handlePATCH);
