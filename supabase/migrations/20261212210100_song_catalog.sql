-- Song catalog (roadmap E1/E4).
--
-- Until now a "song" row was one audio file inside one project. The catalog
-- separates the composition from its files:
--   catalog_songs  — the song itself (title, aliases, album, status, bpm, key),
--                    library-wide, so any clip or cut can refer to it
--   lyric_sheets   — versioned lyrics; raw_text is kept exactly as written
--                    (chords, singer tags, notes), lines is the parsed form
--   songs          — unchanged audio-file table; gains catalog_song_id + kind
--                    (master/demo/practice/stem/reference) so music beds and
--                    sync keep working untouched
--   clip_songs     — which song a clip contains (optionally a time range and
--                    section), how we know (method), and whether a person
--                    confirmed it. Agents write 'proposed'; humans confirm.

create table if not exists catalog_songs (
  id           uuid primary key default gen_random_uuid(),
  library_id   uuid not null references libraries(id) on delete cascade,
  title        text not null,
  aliases      text[] not null default '{}',
  album        text,
  status       text not null default 'idea'
               check (status in ('idea', 'demo', 'tracking', 'mixing', 'released')),
  bpm          real,
  musical_key  text,
  notes        text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create unique index if not exists catalog_songs_library_title_uidx
  on catalog_songs(library_id, lower(title));

create table if not exists lyric_sheets (
  id          uuid primary key default gen_random_uuid(),
  song_id     uuid not null references catalog_songs(id) on delete cascade,
  version     int  not null,
  raw_text    text not null,
  lines       jsonb not null default '[]',   -- [{section, text, singer, backing, chords}]
  sung_text   text not null default '',      -- plain lyrics for the aligner
  source      text not null default 'human', -- human | transcript_draft | agent
  created_by  text,                          -- email
  is_current  boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (song_id, version)
);
create unique index if not exists lyric_sheets_one_current_uidx
  on lyric_sheets(song_id) where is_current;

alter table songs add column if not exists catalog_song_id uuid references catalog_songs(id) on delete set null;
alter table songs add column if not exists kind text not null default 'reference';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'songs_kind_check') then
    alter table songs add constraint songs_kind_check
      check (kind in ('master', 'demo', 'practice', 'stem', 'reference'));
  end if;
end $$;
alter table songs add column if not exists stem_type text;
create index if not exists songs_catalog_song_id_idx on songs(catalog_song_id);

create table if not exists clip_songs (
  id          uuid primary key default gen_random_uuid(),
  clip_id     uuid not null references clips(id) on delete cascade,
  song_id     uuid not null references catalog_songs(id) on delete cascade,
  start_s     double precision,               -- null = whole clip
  end_s       double precision,
  section     text,                           -- e.g. 'chorus', 'bridge'
  method      text not null default 'human'
              check (method in ('lyrics', 'audio_sync', 'stem_match', 'melody', 'mention', 'session', 'human')),
  confidence  real,
  evidence    text,
  status      text not null default 'proposed' check (status in ('proposed', 'confirmed', 'rejected')),
  created_by  text,                           -- email or 'librarian'
  created_at  timestamptz not null default now()
);
create index if not exists clip_songs_clip_idx on clip_songs(clip_id);
create index if not exists clip_songs_song_idx on clip_songs(song_id);
create unique index if not exists clip_songs_whole_clip_uidx
  on clip_songs(clip_id, song_id) where start_s is null;

-- ── access ──────────────────────────────────────────────────────────────────
create or replace function public.can_access_catalog_song(sid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from catalog_songs s where s.id = sid and public.is_library_member(s.library_id)
  );
$$;
grant execute on function public.can_access_catalog_song(uuid) to authenticated, service_role;

alter table catalog_songs enable row level security;
alter table lyric_sheets  enable row level security;
alter table clip_songs    enable row level security;

drop policy if exists catalog_songs_member_all on catalog_songs;
create policy catalog_songs_member_all on catalog_songs for all to authenticated
  using (public.is_library_member(library_id)) with check (public.is_library_member(library_id));

drop policy if exists lyric_sheets_member_all on lyric_sheets;
create policy lyric_sheets_member_all on lyric_sheets for all to authenticated
  using (public.can_access_catalog_song(song_id)) with check (public.can_access_catalog_song(song_id));

drop policy if exists clip_songs_member_all on clip_songs;
create policy clip_songs_member_all on clip_songs for all to authenticated
  using (public.can_access_clip(clip_id) and public.can_access_catalog_song(song_id))
  with check (public.can_access_clip(clip_id) and public.can_access_catalog_song(song_id));

grant select, insert, update, delete on public.catalog_songs to authenticated, service_role;
grant select, insert, update, delete on public.lyric_sheets  to authenticated, service_role;
grant select, insert, update, delete on public.clip_songs    to authenticated, service_role;
