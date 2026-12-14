export const dynamic = "force-dynamic";

import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { NewProjectForm } from "./NewProjectForm";
import { PageHeader } from "@/components/PageHeader";

function statusLabel(status: string) {
  switch (status) {
    case "uploading":
      return "Uploading";
    case "transcribing":
      return "Transcribing";
    case "transcribed":
      return "Ready";
    case "rendering":
      return "Rendering";
    case "done":
      return "Done";
    case "error":
      return "Error";
    default:
      return status;
  }
}

function statusColor(status: string) {
  switch (status) {
    case "done":
      return "text-green-700";
    case "error":
      return "text-red-500";
    case "transcribed":
      return "text-ink";
    default:
      return "text-muted";
  }
}

export default async function Home() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { data: projects } = await supabase
    .from("projects")
    .select("id, name, status, created_at")
    .order("created_at", { ascending: false });

  const initial = (user?.email ?? "?").charAt(0).toUpperCase();

  return (
    <main className="flex flex-col min-h-full">
      <PageHeader
        eyebrow="LyricSync"
        title="Your library"
        actions={
          user && (
            <Link
              href="/settings"
              aria-label="Settings"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-ink text-sm font-semibold text-white"
            >
              {initial}
            </Link>
          )
        }
      />

      <div className="flex flex-col gap-4 px-4 pt-4 pb-8 max-w-lg mx-auto w-full">
        <NewProjectForm />

        {projects && projects.length > 0 ? (
          <>
            <h2 className="pt-2 text-[17px] font-semibold">Projects</h2>
            <ul className="flex flex-col gap-2">
              {projects.map((project) => (
                <li key={project.id}>
                  <Link
                    href={`/projects/${project.id}`}
                    className="flex min-h-14 items-center justify-between rounded-2xl bg-mist px-4 py-3 transition-transform active:scale-[0.99]"
                  >
                    <span className="text-[15px] font-medium truncate pr-2">{project.name}</span>
                    <span className={`shrink-0 text-xs ${statusColor(project.status)}`}>
                      {statusLabel(project.status)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <div className="rounded-2xl bg-mist px-5 py-6 text-center">
            <p className="text-[15px] font-semibold">Nothing here yet</p>
            <p className="mt-1 text-sm text-muted">
              Save a video to Dropbox in Apps › LyricSync and it lands here in a few minutes,
              or start a project above.
            </p>
          </div>
        )}
      </div>
    </main>
  );
}
