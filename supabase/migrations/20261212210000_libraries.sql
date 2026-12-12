-- Shared libraries (roadmap E1, step 1).
--
-- Until now every row was scoped to one person: RLS joined each table up to
-- projects and compared projects.owner with the caller's JWT email. That made
-- it impossible to share footage with a second person (e.g. a bandmate with
-- their own login) and copied the same join into ~15 policies.
--
-- This migration introduces:
--   * libraries + library_members (email-keyed, like projects.owner, so API
--     keys and browser sessions resolve the same way)
--   * library_id on projects, clips, songs, stories (backfilled; kept in sync by
--     triggers so existing insert paths need no change)
--   * security-definer helpers: is_library_member(lib) and can_access_*(id),
--     the single place access is decided
--   * every existing policy rewritten to use them. A library member sees all of
--     the library's rows; the old "owner email" rule is kept as an OR so no
--     existing access can be lost even if a row were somehow un-backfilled.
--
-- No visible behavior change for a single-owner library.

-- ── tables ──────────────────────────────────────────────────────────────────
create table if not exists libraries (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  created_by  text not null,                 -- email
  created_at  timestamptz not null default now()
);

create table if not exists library_members (
  library_id  uuid not null references libraries(id) on delete cascade,
  email       text not null,
  role        text not null default 'owner' check (role in ('owner', 'editor', 'viewer')),
  created_at  timestamptz not null default now(),
  primary key (library_id, email)
);
create index if not exists library_members_email_idx on library_members(email);

-- ── membership helpers (security definer: bypass RLS on the lookup itself) ──
create or replace function public.is_library_member(lib uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from library_members m
    where m.library_id = lib and m.email = (auth.jwt() ->> 'email')
  );
$$;

create or replace function public.can_write_library(lib uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from library_members m
    where m.library_id = lib and m.email = (auth.jwt() ->> 'email')
      and m.role in ('owner', 'editor')
  );
$$;

-- Owner check lives in a function so library_members' own policy doesn't
-- query library_members under RLS (that would recurse).
create or replace function public.is_library_owner(lib uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from library_members m
    where m.library_id = lib and m.email = (auth.jwt() ->> 'email') and m.role = 'owner'
  );
$$;

-- The caller's default library: the oldest one they belong to.
create or replace function public.default_library_for(member_email text)
returns uuid
language sql stable security definer set search_path = public as $$
  select m.library_id from library_members m
  join libraries l on l.id = m.library_id
  where m.email = member_email
  order by l.created_at, l.id
  limit 1;
$$;

-- ── library_id columns ──────────────────────────────────────────────────────
alter table projects add column if not exists library_id uuid references libraries(id);
alter table clips    add column if not exists library_id uuid references libraries(id);
alter table songs    add column if not exists library_id uuid references libraries(id);
alter table stories  add column if not exists library_id uuid references libraries(id);
create index if not exists projects_library_id_idx on projects(library_id);
create index if not exists clips_library_id_idx    on clips(library_id);
create index if not exists songs_library_id_idx    on songs(library_id);
create index if not exists stories_library_id_idx  on stories(library_id);

-- ── backfill: one library per existing project owner ────────────────────────
do $$
declare
  o text;
  lib uuid;
begin
  for o in select distinct owner from projects loop
    lib := public.default_library_for(o);
    if lib is null then
      insert into libraries (name, created_by) values ('My library', o) returning id into lib;
      insert into library_members (library_id, email, role) values (lib, o, 'owner');
    end if;
    update projects set library_id = lib where owner = o and library_id is null;
  end loop;
end $$;

update clips c   set library_id = p.library_id from projects p where p.id = c.project_id and c.library_id is null;
update songs s   set library_id = p.library_id from projects p where p.id = s.project_id and s.library_id is null;
update stories s set library_id = p.library_id from projects p where p.id = s.project_id and s.library_id is null;

-- ── keep library_id filled on insert (existing code paths don't set it) ─────
create or replace function public.projects_set_library()
returns trigger language plpgsql security definer set search_path = public as $$
declare lib uuid;
begin
  if new.library_id is null then
    lib := public.default_library_for(new.owner);
    if lib is null then
      insert into libraries (name, created_by) values ('My library', new.owner) returning id into lib;
      insert into library_members (library_id, email, role) values (lib, new.owner, 'owner');
    end if;
    new.library_id := lib;
  end if;
  return new;
end $$;

drop trigger if exists projects_set_library on projects;
create trigger projects_set_library before insert on projects
  for each row execute function public.projects_set_library();

create or replace function public.child_set_library_from_project()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.library_id is null and new.project_id is not null then
    select p.library_id into new.library_id from projects p where p.id = new.project_id;
  end if;
  return new;
end $$;

drop trigger if exists clips_set_library on clips;
create trigger clips_set_library before insert on clips
  for each row execute function public.child_set_library_from_project();
drop trigger if exists songs_set_library on songs;
create trigger songs_set_library before insert on songs
  for each row execute function public.child_set_library_from_project();
drop trigger if exists stories_set_library on stories;
create trigger stories_set_library before insert on stories
  for each row execute function public.child_set_library_from_project();

-- ── access helpers per parent row ───────────────────────────────────────────
create or replace function public.can_access_project(pid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from projects p where p.id = pid
      and (p.owner = (auth.jwt() ->> 'email') or public.is_library_member(p.library_id))
  );
$$;

create or replace function public.can_access_clip(cid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from clips c where c.id = cid
      and (public.is_library_member(c.library_id) or public.can_access_project(c.project_id))
  );
$$;

create or replace function public.can_access_song(sid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from songs s where s.id = sid
      and (public.is_library_member(s.library_id) or public.can_access_project(s.project_id))
  );
$$;

create or replace function public.can_access_story(sid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from stories s where s.id = sid
      and (public.is_library_member(s.library_id) or public.can_access_project(s.project_id))
  );
$$;

-- ── RLS for the new tables ──────────────────────────────────────────────────
alter table libraries enable row level security;
alter table library_members enable row level security;

drop policy if exists libraries_member_read on libraries;
create policy libraries_member_read on libraries
  for select to authenticated using (public.is_library_member(id));
drop policy if exists libraries_owner_write on libraries;
create policy libraries_owner_write on libraries
  for update to authenticated using (public.can_write_library(id)) with check (public.can_write_library(id));

drop policy if exists library_members_read on library_members;
create policy library_members_read on library_members
  for select to authenticated using (public.is_library_member(library_id));
drop policy if exists library_members_owner_write on library_members;
create policy library_members_owner_write on library_members
  for all to authenticated
  using (public.is_library_owner(library_id))
  with check (public.is_library_owner(library_id));

grant select, insert, update, delete on public.libraries to authenticated, service_role;
grant select, insert, update, delete on public.library_members to authenticated, service_role;

-- ── rewrite the existing policies ───────────────────────────────────────────
drop policy if exists projects_owner_all on projects;
create policy projects_owner_all on projects for all to authenticated
  using (owner = (auth.jwt() ->> 'email') or public.is_library_member(library_id))
  with check (owner = (auth.jwt() ->> 'email') or public.is_library_member(library_id));

drop policy if exists clips_owner_all on clips;
create policy clips_owner_all on clips for all to authenticated
  using (public.is_library_member(library_id) or public.can_access_project(project_id))
  with check (public.is_library_member(library_id) or public.can_access_project(project_id));

drop policy if exists songs_owner_all on songs;
create policy songs_owner_all on songs for all to authenticated
  using (public.is_library_member(library_id) or public.can_access_project(project_id))
  with check (public.is_library_member(library_id) or public.can_access_project(project_id));

drop policy if exists stories_owner_all on stories;
create policy stories_owner_all on stories for all to authenticated
  using (public.is_library_member(library_id) or public.can_access_project(project_id))
  with check (public.is_library_member(library_id) or public.can_access_project(project_id));

drop policy if exists generation_rounds_owner_all on generation_rounds;
create policy generation_rounds_owner_all on generation_rounds for all to authenticated
  using (public.can_access_project(project_id)) with check (public.can_access_project(project_id));

drop policy if exists clip_search_docs_owner_all on clip_search_docs;
create policy clip_search_docs_owner_all on clip_search_docs for all to authenticated
  using (public.can_access_project(project_id)) with check (public.can_access_project(project_id));

drop policy if exists clip_alignments_owner_all on clip_alignments;
create policy clip_alignments_owner_all on clip_alignments for all to authenticated
  using (public.can_access_clip(clip_id)) with check (public.can_access_clip(clip_id));

drop policy if exists clip_embeddings_owner_all on clip_embeddings;
create policy clip_embeddings_owner_all on clip_embeddings for all to authenticated
  using (public.can_access_clip(clip_id)) with check (public.can_access_clip(clip_id));

drop policy if exists clip_inspections_owner_all on clip_inspections;
create policy clip_inspections_owner_all on clip_inspections for all to authenticated
  using (public.can_access_clip(clip_id)) with check (public.can_access_clip(clip_id));

drop policy if exists clip_signals_owner_all on clip_signals;
create policy clip_signals_owner_all on clip_signals for all to authenticated
  using (public.can_access_clip(clip_id)) with check (public.can_access_clip(clip_id));

drop policy if exists visual_analyses_owner_all on visual_analyses;
create policy visual_analyses_owner_all on visual_analyses for all to authenticated
  using (public.can_access_clip(clip_id)) with check (public.can_access_clip(clip_id));

drop policy if exists lyric_alignments_owner_all on lyric_alignments;
create policy lyric_alignments_owner_all on lyric_alignments for all to authenticated
  using ((clip_id is not null and public.can_access_clip(clip_id))
      or (song_id is not null and public.can_access_song(song_id)))
  with check ((clip_id is not null and public.can_access_clip(clip_id))
      or (song_id is not null and public.can_access_song(song_id)));

drop policy if exists feedback_owner_all on feedback;
create policy feedback_owner_all on feedback for all to authenticated
  using (public.can_access_story(story_id)) with check (public.can_access_story(story_id));

drop policy if exists story_revisions_owner_all on story_revisions;
create policy story_revisions_owner_all on story_revisions for all to authenticated
  using (public.can_access_story(story_id)) with check (public.can_access_story(story_id));

-- default_library_for takes an arbitrary email: internal use only (triggers).
revoke execute on function public.default_library_for(text) from public, anon, authenticated;

grant execute on function public.is_library_member(uuid), public.can_write_library(uuid), public.is_library_owner(uuid),
  public.can_access_project(uuid), public.can_access_clip(uuid), public.can_access_song(uuid),
  public.can_access_story(uuid) to authenticated, service_role;
