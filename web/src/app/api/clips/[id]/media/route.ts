import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth/resolve";
import { presignDownload } from "@/lib/r2/client";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── GET /api/clips/[id]/media ────────────────────────────────────────────────
// 302 to a signed URL for the clip's source video, so the library browser can
// play it inline (<video src>). RLS-scoped: a clip the caller can't see is 404.

async function handleGET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id: clipId } = await context.params;
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: clip } = await auth.supabase
    .from("clips")
    .select("id, r2_key")
    .eq("id", clipId)
    .maybeSingle();
  if (!clip?.r2_key) return NextResponse.json({ error: "Clip not found" }, { status: 404 });

  const url = await presignDownload(clip.r2_key, 3600);
  return NextResponse.redirect(url, { status: 302, headers: { "Cache-Control": "private, max-age=1800" } });
}

export const GET = withUsage("/api/clips/[id]/media", "GET", handleGET);
