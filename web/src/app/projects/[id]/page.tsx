export const dynamic = "force-dynamic";

import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { StatusPoller, type ProjectStatus, type ClipStatus } from "./StatusPoller";
import { StoragePanel } from "./StoragePanel";
import { SongsPanel } from "./SongsPanel";
import { PageHeader } from "@/components/PageHeader";
import { CoverHeader } from "@/components/CoverHeader";
import { coverClip, fmtDay, fmtDuration, shotRange, totalSecs } from "@/lib/library/sessions";

export default async function ProjectPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: projectId } = await params;

  const supabase = await createClient();
  const { data: project, error } = await supabase
    .from("projects")
    .select("id, name, status, error_message, created_at, clips(id, project_id, filename, status, error_message, duration_secs, recorded_at, created_at)")
    .eq("id", projectId)
    .maybeSingle();

  if (error) {
    console.error("Project fetch error:", error.message);
    throw new Error(error.message);
  }
  if (!project) notFound();

  const clips = (project.clips ?? []) as Array<{
    id: string;
    filename: string;
    status: string;
    error_message?: string | null;
    duration_secs: number | null;
    project_id: string;
    recorded_at: string | null;
    created_at: string;
  }>;
  const cover = coverClip(clips.filter((c) => c.status !== "error"));
  const meta = [
    fmtDay(shotRange(clips).start, { weekday: "short", month: "short", day: "numeric" }),
    `${clips.length} clip${clips.length === 1 ? "" : "s"}`,
    clips.length ? fmtDuration(totalSecs(clips)) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <main className="flex flex-col min-h-full">
      {cover ? (
        <>
          <CoverHeader clipId={cover.id} back="/" />
          <div className="mx-auto w-full max-w-lg px-4 pt-5">
            <h1 className="font-serif text-[38px] leading-[1.02] tracking-[-0.01em] break-words">{project.name}</h1>
            <p className="mt-1 text-sm text-muted">{meta}</p>
          </div>
        </>
      ) : (
        <PageHeader back="/" title={project.name} subtitle={meta} />
      )}

      <div className="flex flex-col gap-5 px-4 py-6 max-w-lg mx-auto w-full">
        <StatusPoller
          projectId={projectId}
          initialProject={{
            id: project.id,
            name: project.name,
            status: project.status as ProjectStatus,
            error_message: project.error_message,
          }}
          initialClips={clips.map((c) => ({
            id: c.id,
            filename: c.filename,
            status: c.status as ClipStatus,
            error_message: c.error_message,
            duration_secs: c.duration_secs,
          }))}
        />

        <SongsPanel projectId={projectId} />

        <StoragePanel projectId={projectId} />
      </div>
    </main>
  );
}
