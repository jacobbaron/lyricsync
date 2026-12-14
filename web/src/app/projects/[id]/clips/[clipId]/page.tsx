export const dynamic = "force-dynamic";

import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ClipPlayer } from "./ClipPlayer";

// The clip player (mobile redesign, phase 3): a dark, full-screen view to watch
// a clip, jump to its tagged moments, and tag people by tapping their face.
// The waveform / speech / word-timing tool lives at ./audio.

export default async function ClipPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; clipId: string }>;
  searchParams: Promise<{ from?: string; t?: string }>;
}) {
  const { id: projectId, clipId } = await params;
  const { from, t } = await searchParams;
  const startAt = t != null && Number.isFinite(Number(t)) && Number(t) > 0 ? Number(t) : null;

  const supabase = await createClient();
  const { data: clip, error } = await supabase
    .from("clips")
    .select("id, project_id, filename, duration_secs, recorded_at, created_at, visual_description, projects(name)")
    .eq("id", clipId)
    .maybeSingle();

  if (error) {
    console.error("Clip fetch error:", error.message);
    throw new Error(error.message);
  }
  if (!clip || clip.project_id !== projectId) notFound();

  const proj = clip.projects as { name: string } | { name: string }[] | null;
  const projectName = (Array.isArray(proj) ? proj[0]?.name : proj?.name) ?? null;
  // Only follow same-site paths back (e.g. the session the clip was opened from).
  const back = from && from.startsWith("/") && !from.startsWith("//") ? from : `/projects/${projectId}`;

  return (
    <ClipPlayer
      clip={{
        id: clip.id,
        projectId,
        filename: clip.filename,
        durationSecs: clip.duration_secs ?? null,
        recordedAt: clip.recorded_at ?? null,
        description: clip.visual_description ?? null,
        projectName,
      }}
      back={back}
      startAt={startAt}
    />
  );
}
