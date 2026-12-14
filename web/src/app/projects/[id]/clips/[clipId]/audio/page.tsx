export const dynamic = "force-dynamic";

import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ClipAudioViz } from "./ClipAudioViz";

import { PageHeader } from "@/components/PageHeader";

export default async function ClipAudioPage({
  params,
}: {
  params: Promise<{ id: string; clipId: string }>;
}) {
  const { id: projectId, clipId } = await params;

  const supabase = await createClient();
  const { data: clip, error } = await supabase
    .from("clips")
    .select("id, project_id, filename, status, duration_secs")
    .eq("id", clipId)
    .maybeSingle();

  if (error) {
    console.error("Clip fetch error:", error.message);
    throw new Error(error.message);
  }
  if (!clip || clip.project_id !== projectId) notFound();

  return (
    <main className="flex flex-col min-h-full">
      <PageHeader back={`/projects/${projectId}/clips/${clipId}`} title={clip.filename} subtitle="Waveform, speech and word timing" wide />

      <div className="flex flex-col gap-4 px-4 py-6 max-w-3xl mx-auto w-full">
        <ClipAudioViz
          clipId={clip.id}
          filename={clip.filename}
          durationSecs={clip.duration_secs ?? null}
        />
      </div>
    </main>
  );
}
