-- Tags + the librarian's daily digest (roadmap E5, step 1).
--
-- Moves the library from rigid projects toward tags in a hierarchy:
--   tags               — library-wide taxonomy. A tag has an optional parent, so
--                        "Studio build › Acoustic panels › Hanging" is three
--                        rows. `kind` says what sort of thing it names. A tag
--                        is 'proposed' only when the librarian asks a person to
--                        settle it; it turns 'active' once a use is approved.
--   clip_tags          — a tag on a clip, optionally on a time range (a moment).
--                        The librarian's tags go live ('approved', source
--                        'agent', reviewed_at null) unless it marks them
--                        'proposed'; a person can reject any of them, and the
--                        rejection is kept. See docs/librarian.md.
--   librarian_runs     — one row per daily run/digest: clips covered, the
--                        digest text, model + token cost, review status.
--   clips.librarian_reviewed_at — set once a digest has covered the clip, so
--                        the queue is "new clips the librarian hasn't seen".
--   libraries.librarian_since   — clips created before this are backlog, not
--                        "new", so the first daily run doesn't dump the whole
--                        library on anyone. Backlog can still be requested.
--
-- Songs stay in clip_songs (catalog songs have lyrics, versions, aliases), not
-- in tags. The digest proposes clip_songs rows the same way (status 'proposed').

create table if not exists tags (
  id           uuid primary key default gen_random_uuid(),
  library_id   uuid not null references libraries(id) on delete cascade,
  parent_id    uuid references tags(id) on delete cascade,
  name         text not null,
  kind         text not null default 'topic'
               check (kind in ('topic', 'activity', 'video_type', 'person', 'pet', 'place', 'brand', 'flag', 'custom')),
  definition   text,                          -- what the tag means; the librarian reads it to stay consistent
  aliases      text[] not null default '{}',
  status       text not null default 'active' check (status in ('proposed', 'active', 'merged', 'archived')),
  merged_into  uuid references tags(id) on delete set null,
  created_by   text,                          -- email or 'librarian'
  created_at   timestamptz not null default now()
);
-- One name per parent (case-insensitive); roots share a sentinel parent.
create unique index if not exists tags_library_parent_name_uidx
  on tags(library_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));
create index if not exists tags_parent_idx on tags(parent_id);

create table if not exists librarian_runs (
  id           uuid primary key default gen_random_uuid(),
  library_id   uuid not null references libraries(id) on delete cascade,
  clip_ids     uuid[] not null default '{}',
  digest       text,                          -- the digest as posted
  model        text,
  tokens_in    int,
  tokens_out   int,
  cost_usd     numeric(10, 5),
  status       text not null default 'open' check (status in ('open', 'reviewed')),
  created_by   text,                          -- 'librarian' or email
  created_at   timestamptz not null default now(),
  reviewed_at  timestamptz
);
create index if not exists librarian_runs_library_idx on librarian_runs(library_id, created_at desc);

create table if not exists clip_tags (
  id           uuid primary key default gen_random_uuid(),
  clip_id      uuid not null references clips(id) on delete cascade,
  tag_id       uuid not null references tags(id) on delete cascade,
  start_s      double precision,              -- null = whole clip
  end_s        double precision,
  note         text,                          -- e.g. what happens in the moment
  status       text not null default 'proposed' check (status in ('proposed', 'approved', 'rejected')),
  source       text not null default 'agent' check (source in ('agent', 'human', 'rule')),
  confidence   real,
  evidence     text,                          -- why: transcript quote, visual, session
  run_id    uuid references librarian_runs(id) on delete set null,
  created_by   text,                          -- email or 'librarian'
  reviewed_by  text,
  reviewed_at  timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists clip_tags_clip_idx on clip_tags(clip_id);
create index if not exists clip_tags_tag_idx on clip_tags(tag_id);
create index if not exists clip_tags_run_idx on clip_tags(run_id);
create unique index if not exists clip_tags_whole_clip_uidx
  on clip_tags(clip_id, tag_id) where start_s is null;

alter table clip_songs add column if not exists run_id uuid references librarian_runs(id) on delete set null;

alter table clips add column if not exists librarian_reviewed_at timestamptz;
alter table libraries add column if not exists librarian_since timestamptz;
update libraries set librarian_since = now() where librarian_since is null;
alter table libraries alter column librarian_since set default now();

-- ── access ──────────────────────────────────────────────────────────────────
create or replace function public.can_access_tag(tid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from tags t where t.id = tid and public.is_library_member(t.library_id));
$$;
grant execute on function public.can_access_tag(uuid) to authenticated, service_role;

alter table tags              enable row level security;
alter table clip_tags         enable row level security;
alter table librarian_runs enable row level security;

drop policy if exists tags_member_all on tags;
create policy tags_member_all on tags for all to authenticated
  using (public.is_library_member(library_id)) with check (public.is_library_member(library_id));

drop policy if exists clip_tags_member_all on clip_tags;
create policy clip_tags_member_all on clip_tags for all to authenticated
  using (public.can_access_clip(clip_id) and public.can_access_tag(tag_id))
  with check (public.can_access_clip(clip_id) and public.can_access_tag(tag_id));

drop policy if exists librarian_runs_member_all on librarian_runs;
create policy librarian_runs_member_all on librarian_runs for all to authenticated
  using (public.is_library_member(library_id)) with check (public.is_library_member(library_id));

grant select, insert, update, delete on public.tags              to authenticated, service_role;
grant select, insert, update, delete on public.clip_tags         to authenticated, service_role;
grant select, insert, update, delete on public.librarian_runs to authenticated, service_role;
