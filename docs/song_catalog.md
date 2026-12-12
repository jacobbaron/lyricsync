# Libraries and the song catalog

## Libraries (shared access)

Every project, clip, song file and story belongs to a **library**
(`library_id`, filled by triggers on insert). People get access through
`library_members` (email + role `owner` | `editor` | `viewer`); RLS on every
table goes through `is_library_member()` / `can_access_*()` in
`supabase/migrations/20261212210000_libraries.sql`. The old "project owner"
rule still applies as an OR, so nothing a person could see before is hidden.

- `GET /api/library` — your libraries and their members (the oldest is your default)
- `PATCH /api/library {id, name}` — rename
- `POST /api/library/members {library_id, email, role}` — add someone (owners only)
- `DELETE /api/library/members?library_id=&email=`

## Song catalog

A **catalog song** is the composition; the existing `songs` table holds its
**audio files** (`kind`: master | demo | practice | stem | reference, linked by
`catalog_song_id`), so music beds and sync are unchanged.

- `GET /api/catalog/songs` — list (lyrics? audio count, clip count)
- `POST /api/catalog/songs {title, album?, aliases?, status?, bpm?, musical_key?, notes?, lyrics?}`
- `GET|PATCH /api/catalog/songs/{id}` — detail: current lyrics (raw + parsed
  lines + sung text), audio files with ~1 h playback URLs, linked clips
- `GET|POST /api/catalog/songs/{id}/lyrics {raw_text, source?}` — versions;
  POST makes a new current version (old ones kept)
- `POST /api/catalog/songs/{id}/audio {song_file_id, kind, stem_type?}`
- `POST /api/catalog/songs/{id}/clips {clip_id, method, status?, confidence?, evidence?, start_s?, end_s?, section?}`
  — "this clip contains this song". Agents send `status: "proposed"`.

Pages: `/catalog` (by album) and `/catalog/{id}` (lyrics with Syd/Jacob/Both
colours and chords, audio players, footage).

### Lyric sheets

Paste lyrics exactly as written: `[chorus]` or `Chorus` headers, chord lines,
`Syd:` / `Jacob:` / `Both:` parts, `(backing vocals)` and notes are all fine.
`web/src/lib/catalog/lyrics.ts` derives `lines`
(`{section, text, singer, backing, chords}`) and `sung_text` (one sung line per
line, backing and notes removed).

The lyric aligner can read the sheet directly:
`POST /api/clips/{id}/align-lyrics {catalog_song_id}` or
`POST /api/songs/{id}/align-lyrics {}` (uses the catalog song the audio file is
linked to).
