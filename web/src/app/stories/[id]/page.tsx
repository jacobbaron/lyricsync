export const dynamic = "force-dynamic";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { StoryViewer } from "./StoryViewer";
import { LibrarySearch } from "./LibrarySearch";
import { MusicBed } from "./MusicBed";
import { PageHeader } from "@/components/PageHeader";
import { sessionUser } from "@/lib/auth/claims";

interface Props {
  params: Promise<{ id: string }>;
}

export default async function StoryPage({ params }: Props) {
  const { id: storyId } = await params;

  const supabase = await createClient();
  const user = await sessionUser(supabase);

  if (!user?.email) {
    redirect("/login");
  }

  const { data: story } = await supabase
    .from("stories")
    .select("id, project_id, title, status, error_message, render_r2_key, created_at, music_json, render_epoch, projects(name)")
    .eq("id", storyId)
    .maybeSingle();

  if (!story) {
    return (
      <main className="min-h-screen flex items-center justify-center">
        <p className="text-zinc-500">Story not found.</p>
      </main>
    );
  }

  const proj = story.projects as { name: string } | { name: string }[] | null;
  const projectName = Array.isArray(proj) ? proj[0]?.name : proj?.name;

  return (
    <main className="flex flex-col min-h-full">
      <PageHeader back="/cuts" title={story.title || "Cut"} subtitle={projectName ?? undefined} />
      <div className="mx-auto max-w-lg w-full px-4 pt-4 pb-8 flex flex-col gap-6">

        {/* Keyed on status + epoch so a bed/caption change (router.refresh)
            remounts the viewer into its polling state. */}
        <StoryViewer
          key={`${story.status}-${story.render_epoch ?? 0}`}
          storyId={storyId}
          initialStory={story}
        />

        <MusicBed
          storyId={storyId}
          projectId={story.project_id}
          initialBed={story.music_json}
        />

        <LibrarySearch storyId={storyId} />
      </div>
    </main>
  );
}
