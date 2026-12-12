-- Automatic ingest from a person's cloud storage (roadmap 4.2, Dropbox first).
--
-- ingest_sources: one connected account per person + provider. The Dropbox app
--   uses "App folder" access, so the token can only ever see Apps/LyricSync.
--   retention = 'relay' copies a file to R2 and then deletes it from Dropbox
--   (works on a free 2 GB plan); 'keep' leaves the original in place.
-- ingest_items: one row per file seen, deduped per source on content_hash, so
--   a re-upload or rename never creates a second clip.
--
-- Tokens are read and written only by the server (service role); the
-- authenticated policies below expose a person's own rows, and the web code
-- never selects refresh_token for the browser.

create table if not exists public.ingest_sources (
  id             uuid primary key default gen_random_uuid(),
  owner          text not null,                       -- email, like projects.owner
  provider       text not null default 'dropbox' check (provider in ('dropbox')),
  account_id     text not null,                       -- Dropbox account_id
  account_email  text,
  account_name   text,
  refresh_token  text not null,
  cursor         text,                                -- list_folder cursor
  retention      text not null default 'relay' check (retention in ('relay', 'keep')),
  project_id     uuid references public.projects(id) on delete set null,
  enabled        boolean not null default true,
  last_sync_at   timestamptz,
  last_error     text,
  created_at     timestamptz not null default now(),
  unique (provider, account_id)
);
create index if not exists ingest_sources_owner_idx on public.ingest_sources(owner);

create table if not exists public.ingest_items (
  id            uuid primary key default gen_random_uuid(),
  source_id     uuid not null references public.ingest_sources(id) on delete cascade,
  external_id   text not null,                        -- Dropbox file id ("id:...")
  path          text not null,
  name          text not null,
  size          bigint,
  content_hash  text not null,
  status        text not null default 'pending'
                check (status in ('pending', 'copying', 'done', 'skipped', 'error')),
  clip_id       uuid references public.clips(id) on delete set null,
  error         text,
  deleted_from_source boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (source_id, content_hash)
);
create index if not exists ingest_items_source_created_idx
  on public.ingest_items(source_id, created_at desc);

alter table public.ingest_sources enable row level security;
alter table public.ingest_items   enable row level security;

drop policy if exists ingest_sources_own on public.ingest_sources;
create policy ingest_sources_own on public.ingest_sources
  for all to authenticated
  using (owner = (auth.jwt() ->> 'email'))
  with check (owner = (auth.jwt() ->> 'email'));

drop policy if exists ingest_items_own on public.ingest_items;
create policy ingest_items_own on public.ingest_items
  for select to authenticated
  using (exists (
    select 1 from public.ingest_sources s
    where s.id = ingest_items.source_id and s.owner = (auth.jwt() ->> 'email')
  ));

grant select, insert, update, delete on public.ingest_sources to authenticated, service_role;
grant select, insert, update, delete on public.ingest_items   to authenticated, service_role;
