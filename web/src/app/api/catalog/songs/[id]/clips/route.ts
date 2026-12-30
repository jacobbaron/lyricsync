import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth/resolve";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── POST /api/catalog/songs/[id]/clips ──────────────────────────────────────
// Record that a clip contains this song. Agents send status "proposed" with
// their method/evidence; a person confirms or rejects. A whole-clip link
// (no start_s) is upserted, so re-sending updates it.
const Body = z.object({
  clip_id: z.string().uuid(),
  method: z.enum(["lyrics", "audio_sync", "stem_match", "melody", "mention", "session", "human"]),
  status: z.enum(["proposed", "confirmed", "rejected"]).optional(),
  confidence: z.number().min(0).max(1).nullable().optional(),
  evidence: z.string().max(2000).nullable().optional(),
  start_s: z.number().min(0).nullable().optional(),
  end_s: z.number().min(0).nullable().optional(),
  section: z.string().trim().max(60).nullable().optional(),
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
  const { supabase, ownerEmail } = auth;

  const row = {
    clip_id: parsed.data.clip_id,
    song_id: id,
    method: parsed.data.method,
    status: parsed.data.status ?? (parsed.data.method === "human" ? "confirmed" : "proposed"),
    confidence: parsed.data.confidence ?? null,
    evidence: parsed.data.evidence ?? null,
    start_s: parsed.data.start_s ?? null,
    end_s: parsed.data.end_s ?? null,
    section: parsed.data.section ?? null,
    created_by: ownerEmail,
  };

  if (row.start_s === null) {
    const { data: existing } = await supabase
      .from("clip_songs")
      .select("id")
      .eq("clip_id", row.clip_id)
      .eq("song_id", id)
      .is("start_s", null)
      .maybeSingle();
    if (existing) {
      const { data, error } = await supabase
        .from("clip_songs")
        .update(row)
        .eq("id", existing.id)
        .select("*")
        .single();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ link: data });
    }
  }

  const { data, error } = await supabase.from("clip_songs").insert(row).select("*").single();
  if (error) {
    // RLS rejects a clip or song outside the caller's libraries.
    const status = error.code === "42501" ? 404 : 500;
    return NextResponse.json({ error: error.message }, { status });
  }
  return NextResponse.json({ link: data }, { status: 201 });
}

export const POST = withUsage("/api/catalog/songs/[id]/clips", "POST", handlePOST);
