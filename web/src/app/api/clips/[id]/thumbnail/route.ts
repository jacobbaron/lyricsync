import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth/resolve";
import { presignDownload } from "@/lib/r2/client";
import { callPerception, cacheKey, readCache, writeCache } from "@/lib/perception/modal";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── GET /api/clips/[id]/thumbnail?t= ─────────────────────────────────────────
// 302 to a signed JPEG of one frame (default: 1 s in, or the middle of a clip
// shorter than 2 s). Same Modal frame extractor and clip_inspections cache as
// /api/clips/[id]/frames, so after the first request it's a cache hit + a
// re-sign. Used as an <img src> by the library browser.

const TTL = 3600;

async function handleGET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id: clipId } = await context.params;
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { supabase } = auth;

  const { data: clip } = await supabase
    .from("clips")
    .select("id, duration_secs")
    .eq("id", clipId)
    .maybeSingle();
  if (!clip) return NextResponse.json({ error: "Clip not found" }, { status: 404 });

  const tParam = Number(new URL(request.url).searchParams.get("t"));
  const dur = clip.duration_secs ?? 0;
  const t = Number.isFinite(tParam) && tParam > 0 ? tParam : dur > 0 && dur < 2 ? dur / 2 : 1;
  const params = { t, n: 1, interval: 1 };
  const key = cacheKey(clipId, "frames", params);

  try {
    let frames = (await readCache(supabase, key))?.frames as { t: number; key: string }[] | undefined;
    if (!frames) {
      const res = await callPerception<{ frames: { t: number; key: string }[] }>("frames", {
        clip_id: clipId,
        ...params,
      });
      frames = res.frames;
      await writeCache(supabase, clipId, "frames", key, params, { frames });
    }
    const first = frames?.[0];
    if (!first) return NextResponse.json({ error: "No frame" }, { status: 404 });
    const url = await presignDownload(first.key, TTL);
    return NextResponse.redirect(url, {
      status: 302,
      // The browser can reuse the redirect for a while; the signed URL lives 1 h.
      headers: { "Cache-Control": "private, max-age=1800" },
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}

export const GET = withUsage("/api/clips/[id]/thumbnail", "GET", handleGET);
