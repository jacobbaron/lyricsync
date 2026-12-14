-- Private song masters + take-level song matches (Q Division song ID).
--
-- * songs.project_id becomes nullable: a song's master bounce belongs to the
--   library's catalog (catalog_song_id + library_id), not to one project.
--   Access already works through library_id (songs_owner_all policy).
-- * songs.third_party_ok: whether this audio may be sent to a third-party
--   model (Deepgram, Gemini, ...). Default false = private: workers must use
--   self-hosted models only (e.g. Whisper on Modal). Jacob's rule: album
--   reference audio never goes to third-party models.
-- * clip_songs gains the Logic take a span came from, the take-file time at
--   start_s, and the audio file (songs row) its sync refers to.

alter table songs alter column project_id drop not null;
alter table songs add column if not exists third_party_ok boolean not null default false;
comment on column songs.third_party_ok is
  'false (default) = private: never send this audio to a third-party model; self-hosted only.';

alter table clip_songs add column if not exists take text;
alter table clip_songs add column if not exists take_start_s double precision;
alter table clip_songs add column if not exists audio_song_id uuid references songs(id) on delete set null;
create index if not exists clip_songs_audio_song_idx on clip_songs(audio_song_id);
