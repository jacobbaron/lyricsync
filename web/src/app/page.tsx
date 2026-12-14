export const dynamic = "force-dynamic";

import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { NewProjectForm } from "./NewProjectForm";
import { PageHeader } from "@/components/PageHeader";
import { Cover } from "@/components/Cover";
import { sessionUser } from "@/lib/auth/claims";
import {
  coverClip,
  fmtDay,
  listSessions,
  shotRange,
  when,
  type CoverClip,
  type SessionSummary,
} from "@/lib/library/sessions";

const NEW_DAYS = 7;

function sessionMeta(s: SessionSummary) {
  const day = fmtDay(s.start);
  const endDay = fmtDay(s.end);
  return [
    day && endDay && endDay !== day ? `${day} – ${endDay}` : day,
    `${s.clips.length} clip${s.clips.length === 1 ? "" : "s"}`,
    s.people.slice(0, 3).join(", ") || null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export default async function Home() {
  const supabase = await createClient();
  const user = await sessionUser(supabase);

  const [{ data: projects }, sessions] = await Promise.all([
    supabase
      .from("projects")
      .select("id, name, status, created_at, clips(id, project_id, filename, duration_secs, recorded_at, created_at)")
      .order("created_at", { ascending: false }),
    listSessions(supabase).catch(() => [] as SessionSummary[]),
  ]);

  const allClips = (projects ?? []).flatMap((p) => (p.clips ?? []) as CoverClip[]);
  const since = Date.now() - NEW_DAYS * 86400_000;
  const fresh = allClips
    .filter((c) => Date.parse(c.created_at) >= since)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));

  const [lead, ...rest] = sessions;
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

      <div className="mx-auto flex w-full max-w-lg flex-col gap-6 pt-4 pb-8 md:max-w-5xl">
        {fresh.length > 0 && (
          <div className="px-4">
            <Link
              href="/library"
              className="flex items-center gap-3 rounded-[18px] bg-mist p-3 transition-transform active:scale-[0.99] md:max-w-md"
            >
              <span className="flex shrink-0">
                {fresh.slice(0, 3).map((c, i) => (
                  <Cover
                    key={c.id}
                    clipId={c.id}
                    className={`h-[52px] w-10 rounded-lg border-2 border-mist ${i ? "-ml-3.5" : ""}`}
                  />
                ))}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-center gap-1.5 text-[15px] font-semibold">
                  <span className="h-2 w-2 rounded-full bg-accent" />
                  {fresh.length} new clip{fresh.length === 1 ? "" : "s"}
                </span>
                <span className="truncate text-[13px] text-muted">In the last week</span>
              </span>
              <span className="btn-ink !min-h-8 !px-3.5 !text-[13px]">Browse</span>
            </Link>
          </div>
        )}

        {lead && (
          <section className="flex flex-col gap-3">
            <h2 className="px-4 text-[17px] font-semibold">Sessions</h2>
            <div className="px-4">
              <Link
                href={`/sessions/${lead.id}`}
                className="relative block h-[300px] overflow-hidden rounded-[22px] transition-transform active:scale-[0.99] md:h-[380px]"
              >
                <Cover
                  clipId={coverClip(lead.clips)?.id}
                  className="absolute inset-0 h-full w-full"
                  position="50% 30%"
                />
                <span className="absolute inset-x-3 bottom-3 flex items-center justify-between gap-3 rounded-2xl bg-white/95 px-4 py-3.5">
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate font-serif text-[26px] leading-[1.05]">{lead.name}</span>
                    <span className="truncate text-[13px] text-muted">{sessionMeta(lead)}</span>
                  </span>
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent" aria-hidden="true">
                    <svg width="18" height="18" viewBox="0 0 24 24"><path d="M7 4.5v15l13-7.5z" fill="#111" /></svg>
                  </span>
                </span>
              </Link>
            </div>
            {rest.length > 0 && (
              <Row>
                {rest.map((s) => (
                  <Card key={s.id} href={`/sessions/${s.id}`} clip={coverClip(s.clips)} title={s.name} meta={sessionMeta(s)} />
                ))}
              </Row>
            )}
          </section>
        )}

        <section className="flex flex-col gap-3">
          <h2 className="px-4 text-[17px] font-semibold">Projects</h2>
          {projects && projects.length > 0 ? (
            <ul className="grid grid-cols-2 gap-x-3 gap-y-5 px-4 sm:grid-cols-3 lg:grid-cols-5">
              {projects.map((p, i) => {
                const clips = ((p.clips ?? []) as CoverClip[]).sort((a, b) => when(a).localeCompare(when(b)));
                const { end: shot } = shotRange(clips);
                return (
                  <li key={p.id} className="animate-rise" style={{ ["--i" as string]: i }}>
                    <Card
                      href={`/projects/${p.id}`}
                      clip={coverClip(clips)}
                      title={p.name}
                      meta={[fmtDay(shot), `${clips.length} clip${clips.length === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}
                      fluid
                    />
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="mx-4 rounded-2xl bg-mist px-5 py-6 text-center">
              <p className="text-[15px] font-semibold">Nothing here yet</p>
              <p className="mt-1 text-sm text-muted">
                Save a video to Dropbox in Apps › LyricSync and it lands here in a few minutes.
              </p>
            </div>
          )}
          <div className="px-4 pt-2 md:max-w-sm">
            <NewProjectForm />
          </div>
        </section>
      </div>
    </main>
  );
}

function Row({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex snap-x gap-3 overflow-x-auto px-4 pb-1 [scrollbar-width:none]">{children}</div>
  );
}

function Card({
  href,
  clip,
  title,
  meta,
  fluid = false,
}: {
  href: string;
  clip: CoverClip | null;
  title: string;
  meta: string;
  fluid?: boolean;
}) {
  return (
    <Link
      href={href}
      className={`group flex shrink-0 snap-start flex-col gap-2 ${fluid ? "w-full" : "w-[150px]"}`}
    >
      <Cover
        clipId={clip?.id}
        className={`w-full rounded-2xl transition-transform group-active:scale-[0.98] ${fluid ? "aspect-[4/5]" : "h-[190px]"}`}
      />
      <span className="flex flex-col">
        <span className="truncate text-[14px] font-semibold">{title}</span>
        <span className="truncate text-xs text-muted">{meta}</span>
      </span>
    </Link>
  );
}
