-- Watch a named folder in a full-Dropbox connection (e.g. /Lyricsync) instead
-- of only the app folder. '' = the root of whatever the token can see (the
-- app folder for App-folder apps). Relay deletes are limited to this folder.
alter table public.ingest_sources add column if not exists folder_path text not null default '';

-- Byte-identical copies of an item (Dropbox "x (1).mov" re-uploads). In relay
-- mode they're deleted together with the original once the copy is verified.
alter table public.ingest_items add column if not exists duplicate_external_ids text[] not null default '{}';
