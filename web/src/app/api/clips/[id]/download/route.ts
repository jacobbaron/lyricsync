import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth/resolve";
import { getObjectStream, presignDownload } from "@/lib/r2/client";
import { clipDownloadName, videoMimeType } from "@/lib/library/share";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";
// A long clip can be a few hundred MB; give the stream time to finish.
export const maxDuration = 300;

// ── GET /api/clips/[id]/download ─────────────────────────────────────────────
// The clip's original video file, as a download.
//
//   (default)   302 to a presigned R2 URL that saves as the clip's filename.
//               Bytes go straight from R2 to the browser.
//   ?stream=1   Same-origin stream of the bytes. The library's "Share" button
//               uses this: navigator.share({files}) needs the file as a Blob,
//               and R2 sends no CORS headers, so fetch() of a presigned URL
//               fails in the browser.
//
// RLS-scoped: a clip the caller can't see is 404.

async function handleGET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id: clipId } = await context.params;
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: clip } = await auth.supabase
    .from("clips")
    .select("id, r2_key, filename")
    .eq("id", clipId)
    .maybeSingle();
  if (!clip?.r2_key) return NextResponse.json({ error: "Clip not found" }, { status: 404 });

  const name = clipDownloadName(clip.filename, clip.r2_key);
  const disposition = `attachment; filename="${name.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`;

  if (new URL(request.url).searchParams.get("stream") !== "1") {
    const url = await presignDownload(clip.r2_key, 3600, disposition);
    return NextResponse.redirect(url, { status: 302, headers: { "Cache-Control": "private, no-store" } });
  }

  const obj = await getObjectStream(clip.r2_key);
  if (!obj) return NextResponse.json({ error: "Clip file missing" }, { status: 404 });

  const headers: Record<string, string> = {
    "Content-Type": videoMimeType(name, obj.contentType),
    "Content-Disposition": disposition,
    "Cache-Control": "private, no-store",
  };
  if (obj.size != null) headers["Content-Length"] = String(obj.size);
  return new Response(obj.body, { headers });
}

export const GET = withUsage("/api/clips/[id]/download", "GET", handleGET);
