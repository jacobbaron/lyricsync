# Multicam song view (all angles of a take, synced to the master)

Page: `/catalog/{song_id}/angles` (linked as "Watch all angles" from the song
page). API: `GET /api/catalog/songs/{song_id}/angles`. Code:
`web/src/lib/songs/multicam.ts`, `web/src/app/catalog/[id]/angles/`.

## Data it reads

- **Master bounce** — newest `songs` row with `kind='master'`, `status='ready'`
  and `catalog_song_id = {song_id}`. Bounces are private reference audio
  (`songs.third_party_ok = false`): they are only signed for the caller's own
  browser here and never sent to any third-party API.
- **Angles** — every `clip_alignments` row against that bounce with
  `status='ready'`. One row = one span of one video (a clip that covers two
  takes has two rows). `song_start` is the bounce time at `footage_start`, so
  `song_t = clip_t + offset`, `offset = song_start - footage_start`.
- **Takes** — `clip_songs.take` (the Logic pass suffix, e.g. `03_09`) of the
  row for the same clip whose `start_s` is nearest `footage_start`. Rows with
  `status='rejected'` are hidden; `proposed` shows as "likely".
- **Phone** — derived from the filename for now: `PXL_` = drum phone,
  `IMG_67xx` = guitar phone, `IMG_23xx` = phone 3, other `IMG_NNNN` = "Phone NNNN".

## Playback

The master `<audio>` is the clock. Each video is muted and steered to
`clip_t = song_t - offset`: small drift is corrected with `playbackRate`
(0.92–1.08), anything over 0.3 s with a seek (rate-limited). All videos of
the take stay mounted; "One" and "All" are two CSS layouts of the same
elements, so switching angle never reloads a video, and the old angle stays
on screen until the new one has a frame. "Hear: phone" swaps the master for
the chosen phone's own audio (handy to check sync).

## Proxies

Videos play from `clips.proxy_r2_key` when set: a 540p (short side) H.264
copy made by Modal `_proxy_worker` with ffmpeg (self-hosted). The hourly
`proxy_backfill` cron queues clips without one, song-synced clips first, 25
per run. Failures land in `clips.proxy_error` (cleared rows get retried).
Without a proxy the original is used.
