import { NextResponse } from "next/server";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveAuth } from "@/lib/auth/resolve";
import { deleteObjects, deletePrefix, getObjectText, putObjectJson } from "@/lib/r2/client";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// Either mark an upload complete, or (a person) rewrite the clip's
// description. A human-written description is never overwritten by a Gemini
// re-analysis or the librarian.
const PatchBody = z.union([
  z.object({ status: z.literal("uploading_complete") }),
  z.object({ visual_description: z.string().trim().min(1).max(1000) }),
]);

async function handlePATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id: clipId } = await context.params;

  const body = await request.json().catch(() => null);
  const parsed = PatchBody.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request body", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { supabase } = auth;

  const { data, error } = await supabase
    .from("clips")
    .update(
      "status" in parsed.data
        ? { status: parsed.data.status }
        : { visual_description: parsed.data.visual_description, visual_description_source: "human" },
    )
    .eq("id", clipId)
    .select("status" in parsed.data ? "id, status" : "id, visual_description, visual_description_source")
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  if (!data) {
    return NextResponse.json({ error: "Clip not found" }, { status: 404 });
  }

  return NextResponse.json(data);
}

// DELETE — removes a clip and everything stored for it: its R2 folder
// (original, audio, analyses, frames), its words in the project's merged
// transcript, and (by cascade) its analyses, tags, alignments and signals.
//
// Refused while the clip is mid-transcription (a worker is writing to it) and
// when a story's timeline uses it, so a delete never breaks a saved cut.
const BUSY_STATUSES = ["transcribing"];

// Stories whose edit references this clip: by clip_id anywhere (cross-project
// timeline items), or by filename in the clip's own project — unless another
// clip there has the same filename (e.g. a camera proxy), which would still
// resolve that reference after the delete.
async function storiesUsingClip(
  supabase: SupabaseClient,
  clip: { id: string; project_id: string; filename: string },
): Promise<{ id: string; title: string | null }[]> {
  const found = new Map<string, { id: string; title: string | null }>();
  const add = (rows: { id: string; title: string | null }[] | null) =>
    (rows ?? []).forEach((r) => found.set(r.id, r));

  const { data: byId } = await supabase
    .from("stories")
    .select("id, title")
    .contains("timeline_json", { tracks: [{ items: [{ clip_id: clip.id }] }] });
  add(byId);

  const { count: twins } = await supabase
    .from("clips")
    .select("id", { count: "exact", head: true })
    .eq("project_id", clip.project_id)
    .eq("filename", clip.filename)
    .neq("id", clip.id);
  if (!twins) {
    const { data: byTimeline } = await supabase
      .from("stories")
      .select("id, title")
      .eq("project_id", clip.project_id)
      .contains("timeline_json", { tracks: [{ items: [{ source: clip.filename }] }] });
    add(byTimeline);
    const { data: byRanges } = await supabase
      .from("stories")
      .select("id, title")
      .eq("project_id", clip.project_id)
      .contains("ranges_json", [{ source: clip.filename }]);
    add(byRanges);
  }
  return [...found.values()];
}

async function handleDELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id: clipId } = await context.params;

  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { supabase } = auth;

  // RLS ensures the caller can see (and so delete) this clip.
  const { data: clip } = await supabase
    .from("clips")
    .select("id, status, project_id, filename, r2_key, transcript_r2_key")
    .eq("id", clipId)
    .maybeSingle();

  if (!clip) {
    return NextResponse.json({ error: "Clip not found" }, { status: 404 });
  }
  if (BUSY_STATUSES.includes(clip.status)) {
    return NextResponse.json(
      { error: `Clip is still ${clip.status}; try again when it finishes` },
      { status: 409 },
    );
  }

  const usedBy = await storiesUsingClip(supabase, clip);
  if (usedBy.length > 0) {
    return NextResponse.json(
      {
        error: "Clip is used in a saved cut; remove it from the cut first",
        stories: usedBy,
      },
      { status: 409 },
    );
  }

  // Storage first, so a failure leaves the row (and nothing orphaned).
  const prefix = `projects/${clip.project_id}/clips/${clip.id}/`;
  await deletePrefix(prefix);
  await deleteObjects([clip.r2_key, clip.transcript_r2_key]);

  // Drop this clip's words from the project's merged transcript. Words carry
  // source_path = the clip's r2_key, which is unique (filenames are not).
  if (clip.r2_key) {
    const mergedKey = `projects/${clip.project_id}/merged.json`;
    try {
      const merged = JSON.parse(await getObjectText(mergedKey)) as {
        words?: { source_path?: string }[];
      };
      if (Array.isArray(merged.words)) {
        const before = merged.words.length;
        merged.words = merged.words.filter((w) => w.source_path !== clip.r2_key);
        if (merged.words.length !== before) await putObjectJson(mergedKey, merged);
      }
    } catch {
      // No merged transcript yet — nothing to prune.
    }
  }

  const { error } = await supabase.from("clips").delete().eq("id", clipId);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return new NextResponse(null, { status: 204 });
}

export const PATCH = withUsage("/api/clips/[id]", "PATCH", handlePATCH);
export const DELETE = withUsage("/api/clips/[id]", "DELETE", handleDELETE);
