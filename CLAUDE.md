# lyricsync — Claude Code context

## Architecture

- **Frontend/API**: Next.js 15 (App Router) on Vercel — `web/`
- **Background compute**: Modal — `modal/app.py`
- **Database**: Supabase Postgres — migrations in `supabase/migrations/`, applied via CI (`.github/workflows/db-migrate.yml`; see `supabase/README.md`)
- **Storage**: Cloudflare R2

## Available tools in Claude Code on the web

The following MCP servers are configured and available. Use ToolSearch to load schemas before calling.

### GitHub (`mcp__github__*`)
Full GitHub API: PRs, issues, branches, Actions runs/logs, file contents.
- Create PRs: `mcp__github__create_pull_request`
- Merge PRs: `mcp__github__merge_pull_request`
- List/check Actions runs: `mcp__github__actions_list`
- Get job logs: `mcp__github__get_job_logs`
- Trigger workflows: `mcp__github__actions_run_trigger` (note: dispatch may be 403 — push to main instead)

### Supabase (`mcp__Supabase__*`)
Direct DB access including raw SQL.
- Run queries: `mcp__Supabase__execute_sql` (project_id: `ywfdqggvqrapwvxdzrfi`)
- `mcp__Supabase__apply_migration` — **reads/experiments only; do NOT use it to
  ship schema changes.** It records its own wall-clock version in
  `schema_migrations`, which won't match your migration filename → `db push`
  sees drift and the **DB migrate** CI fails. Ship schema via CI instead (see
  "Database migrations" under Deployment).

### Vercel (`mcp__Vercel__*`)
Deployment status and runtime logs.
- List deployments: `mcp__Vercel__list_deployments` (teamId: `team_So8JEPVFyvQLqx3mubnoLLon`, projectId: `prj_K5m5YMl7JOi22rtr8ehWU4EtOagM`)
- Runtime logs: `mcp__Vercel__get_runtime_logs`
- List teams: `mcp__Vercel__list_teams`

### Cloudflare (`mcp__Cloudflare_Developer_Platform__*` and `mcp__cloudflare__*`)
R2, KV, Workers, D1.

## Deployment

### Vercel (frontend + API routes)
Auto-deploys from `main`. No manual step needed.

### Modal (background workers)
**Cannot be deployed directly from this environment — no Modal token stored here.**

Use the GitHub Action instead:

```bash
# Trigger by pushing any change to modal/ on main
git add modal/app.py && git commit -m "..." && git push origin main
```

The `deploy-modal.yml` workflow fires on any push to `main` that touches `modal/**`.
It uses `MODAL_TOKEN_ID` / `MODAL_TOKEN_SECRET` stored as GitHub secrets.

To manually trigger: push a no-op commit to `modal/app.py` (e.g., append a blank line).

The `workflow_dispatch` trigger exists but the GitHub MCP integration currently returns 403 for dispatch — use the push approach instead.

### Database migrations (ship via CI — never hand-apply)

Schema changes ship through the **DB migrate** Action (`db-migrate.yml`), not by
hand. The flow is seamless if you follow it:

1. Add `supabase/migrations/<YYYYMMDDHHMMSS>_short_name.sql` (14-digit UTC
   timestamp prefix = apply order). Write idempotent SQL (`create ... if not
   exists`, `add column if not exists`).
2. Commit + open a PR. On the PR the Action runs `db push --dry-run` (review
   gate); on merge to `main` it runs `db push`, which records the version =
   **your filename's timestamp**. Filename == recorded version, so no drift.
3. **New `public` table → grant Data API access in the same migration:**
   `grant select, insert, update, delete on public.<t> to authenticated, service_role;`
   Supabase stopped auto-granting on 2026-10-30; without it supabase-js gets
   "permission denied". `scripts/check_migration_grants.py` fails the PR
   otherwise. See supabase/README.md, "Data API grants".

**Do NOT `mcp__Supabase__apply_migration` to ship schema.** It stamps its own
clock version (e.g. `20260701121837`) that won't match your filename
(`20260701120000`), so `db push` reports "Remote migration versions not found in
local migrations directory" and fails *before* running any SQL. If you ever must
pre-apply (e.g. a deploy-order dependency), immediately reconcile so
`recorded version == filename`:
`update supabase_migrations.schema_migrations set version='<filename ts>' where version='<mcp ts>' and name='<name>';`
Then confirm no drift: every `schema_migrations.version` must have a matching
local file. Prefer just letting CI apply it — the migration is additive and CI
runs in ~30s.

### After a merge, verify CI yourself (don't wait for an email)

A merge to `main` fires **several** workflows (CI, Python tests, Deploy Modal,
DB migrate). Don't call a merge done until you've checked them all:

1. Get the merge SHA, then `mcp__github__actions_list list_workflow_runs` per
   workflow (or list all) filtered to that SHA / `branch: main`.
2. **Poll until every run completes** and assert `conclusion == success`.
   Deploy/migrate finish after the merge returns, so an immediate check will
   show `in_progress` — wait it out.
3. On any failure, pull `mcp__github__get_job_logs` (`failed_only: true`),
   diagnose, and fix — proactively, without the user reporting it. Re-running a
   failed run via MCP may 403; push the fix or reconcile state instead.

## Key secrets

| Secret | Where | Purpose |
|---|---|---|
| `MODAL_WEBHOOK_SECRET` | Vercel env | Authenticates Vercel → Modal calls |
| `MODAL_EDIT_URL` | Vercel env | Modal `edit_timeline` endpoint (timeline edit ops, see docs/timeline_editing.md) |
| `MODAL_LYRIC_ALIGN_URL` | Vercel env | Modal `align_lyrics` endpoint (force-align known lyrics, see docs/lyric_alignment.md) |
| `MODAL_MUSIC_ALIGN_URL` | Vercel env | Modal `align_music` endpoint (clip ↔ song sync, see "Music bed / multi-angle") |
| `MODAL_TOKEN_ID` / `MODAL_TOKEN_SECRET` | GitHub secrets | Modal deploy in GHA |
| `GEMINI_API_KEY` | Modal secret `lyricsync-secrets` | Gemini: perception `describe` tool, and clip descriptions only if `VISUAL_VARIANTS["v2"]["engine"]` is set back to `"gemini"`. Clip descriptions (v2) run on **self-hosted Qwen3-VL-30B** by default (`VisualDescriber`, A100 on demand, keyframes + transcript + library context; weights in Volume `lyricsync-hf-cache`). Eval vs Gemini: `experiments/describe_selfhost/`. |
| `DEEPGRAM_API_KEY` | Modal secret `lyricsync-secrets` | Clip/song transcription (Deepgram Nova-3, `modal/stt.py`). Optional: without it, or if Deepgram fails, Whisper large-v3 runs on a Modal T4 instead. `transcript.json` records `engine` (+ `fallback_reason`). Every request sends `mip_opt_out=true` so audio is never used for Deepgram model training (privacy requirement; guarded by `tests/test_stt.py`). |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | Modal secret `lyricsync-secrets` | DB access from Modal workers |
| `CLOUDFLARE_R2_*` / `R2_BUCKET_NAME` / `R2_ENDPOINT` | Modal secret `lyricsync-secrets` | R2 storage from Modal |

To update Modal secrets:
```bash
modal secret create lyricsync-secrets KEY=value --force
```

## Modal image notes

Every Modal image that runs functions from `app.py` must mount **all** local helper modules it imports:

```python
.add_local_file(Path(__file__).parent / "transcript.py", "/root/transcript.py")
.add_local_file(Path(__file__).parent / "timeline.py", "/root/timeline.py")
.add_local_file(Path(__file__).parent / "visual.py", "/root/visual.py")
```

`app.py` imports `transcript` and `timeline` at module level; Modal's cloudpickle captures these globals and the container crash-loops on startup if a file is missing.

## Supabase project

- Project ID: `ywfdqggvqrapwvxdzrfi`
- Region: `us-east-1`
- DB host: `db.ywfdqggvqrapwvxdzrfi.supabase.co`

## Common patterns

### Check if a Modal deploy succeeded
```bash
# Via GHA job list — look for deploy-modal.yml run on the commit
mcp__github__actions_list method=list_workflow_runs resource_id=deploy-modal.yml
```

### Debug a stuck visual analysis
```sql
SELECT id, variant, status, error, debug->>'steps', debug->>'traceback'
FROM visual_analyses
WHERE clip_id = '<clip-uuid>'
ORDER BY created_at DESC
LIMIT 10;
```

### Fire the four VIS-01 variants
```bash
CLIP=<clip-uuid>
for v in flash flash_lowres pro editorial; do
  curl -sL -XPOST -H "Authorization: Bearer $LYRICSYNC_API_KEY" \
    -H 'Content-Type: application/json' \
    "$LYRICSYNC_BASE_URL/api/clips/$CLIP/analyze" \
    -d "{\"variant\":\"$v\"}"
done
```

---

# Agent operational playbook (operating the app, not deploying it)

The notes above are for *deploying*; this is for *inspecting and editing*
LyricSync content via the live app.

## App API key + base URL are already in the web-session env

```bash
BASE="${LYRICSYNC_BASE_URL%/}"        # may have a trailing slash — strip it
curl -sS -H "Authorization: Bearer $LYRICSYNC_API_KEY" "$BASE/api/clips/$CLIP/visual"
```
`LYRICSYNC_API_KEY` (an `lsk_…` bearer token) and `LYRICSYNC_BASE_URL` are
exported in web sessions — no setup. **Tag your calls** so usage logging can tell
agents apart: add `-H "X-LyricSync-Client: claude-code" -H "X-LyricSync-Session:
${CLAUDE_CODE_REMOTE_SESSION_ID:-$CLAUDE_CODE_SESSION_ID}"` (librarian runs use
client `librarian`). Every call is logged to `api_events` (shape only, never
bodies/lyrics/search text); `GET /api/usage/summary?days=7` reports it. See
`docs/usage_logging.md`. Two ways in: the **REST API** (real code
paths — prefer for writes/renders) or **Supabase MCP** `execute_sql`
(project_id `ywfdqggvqrapwvxdzrfi`) for direct reads/bulk queries.

## Data model

`projects → clips → stories`, plus `visual_analyses`, `generation_rounds`.
- **clips**: `filename` (e.g. `IMG_2427.mov`) is what edits reference as
  `source`; `visual_description` holds the `context` visual summary.
- **stories**: the edit lives in **`ranges_json`** (legacy) and/or
  **`timeline_json`** (the EDL the render worker prefers; see
  `modal/timeline.py` + `docs/timeline_editing.md`).

## The edit formats

`ranges_json` — ordered array of `{source, start, end, overlay?}`. `source` is
a clip `filename` or `"blank"` (black card); `start`/`end` are seconds within
the source. `overlay` → ffmpeg drawtext title card:
`{text, in, out, size, position(center|upper|lower), wrap}`. Extra keys pass
through untouched.

`timeline_json` (EDL v1) — `{version, width, height, fps, tracks:[video, text]}`.
Setting `timeline_json` on a story overrides `ranges_json` at render time. This
is how you control the **output frame**: e.g. set `width/height` to `1080x1440`
for 3:4 footage. Per-clip video-item knobs: `speed` (0.25–20×, slow-mo / fast / time-lapse),
`mute` (silence the clip — e.g. a silent time-lapse, via the `set_mute` op)
and `audio_fx` (`echo` | `reverb` | `cavern` — `aecho`-based echo/reverb wash,
e.g. for exaggerated "bad room" gags).
`crop` (`{x, y, w, h}` fractions of the source frame, via `set_crop` or
`insert_clip`) zooms into a region — e.g. face close-ups cut from one wide
shot, kept in sync by reusing the wide's `src_start`/`src_end`.
To animate between two crops of the same clip (a smooth push-in from the wide
to a face, or back out) instead of jump-cutting, set the later item's
`transition_in` to `{"type": "zoom", "duration": 0.5, "easing": "ease_in_out"}`
via `set_transition` (opt-in per cut; doesn't change timing or the bed).

⚠️ **Vocabulary:** "crop" here means **trimming the time range** (`start`/`end`),
**not** reframing the picture.

## Output canvas / letterboxing

The render frame defaults to portrait **1080×1920**. When a story uses that
default frame, the render worker now **auto-fits the canvas to the source
clips' aspect** (`choose_canvas` in `timeline.py`, fed by `ffprobe` display
dims) — uniform 3:4 / 4:3 / landscape footage renders bar-free; mixed-aspect
projects keep the 1080×1920 default. A non-default `timeline_json` canvas is
always respected, so you can pin a frame explicitly.

## Rendering — every edit is persisted

No transient renders. `POST /api/projects/[id]/stories {ranges}` **creates** a
story then renders; `POST /api/stories/[id]/render {ranges?}` **updates** ranges
(or, with an empty body, re-renders the current `timeline_json` in place) — so
any cut is recoverable from the DB. Modal renders by reading the row by
`story_id`.

## Watching / fetching outputs + sending a link to the user

```bash
curl -sS -H "Authorization: Bearer $LYRICSYNC_API_KEY" \
  "$BASE/api/stories/$STORY/signed-url"   # → {playback_url, download_url}, ~1h
```
Returns `409` until `status=done`. **To give the user a video:** hand them the
**`download_url`** as a **clickable Markdown link** —
`[⬇ Download (output.mp4)](<download_url>)` — one-click, no sign-in. Do *not*
use `SendUserFile`, the login-gated `/stories/[id]` page, or a raw pasted URL;
all have failed for the user. The `/api/stories/[id]/video` route needs a
browser session (401 with an API key).

## Libraries + song catalog

Rows belong to a **library** shared by its members (`library_members`); the
**song catalog** (`catalog_songs` + versioned `lyric_sheets` + `clip_songs`)
is library-wide. Look lyrics up there instead of asking for them:
`GET /api/catalog/songs`, `GET /api/catalog/songs/{id}`. See
`docs/song_catalog.md`.

**Who can sign in:** the `ALLOWED_EMAIL` operator(s) (comma-separated) plus
any library member (`web/src/lib/auth/access.ts`). To give someone access, add
them with `POST /api/library/members {library_id, email, role}`; they then
sign in at /login with that email.
The sign-in emails (magic link + first-time confirmation) are
`supabase/templates/*.html`; `.github/workflows/auth-email.yml` pushes them to
the hosted project on merge.

## Private song audio (masters / album references)

`songs.third_party_ok` (default **false**) marks song audio that must never be
sent to a third-party model (Deepgram, Gemini, …). Workers honour it: song
anchor ASR calls `_transcribe_audio(..., allow_third_party=song.third_party_ok)`,
which then skips Deepgram and uses our own Whisper on Modal
(`tests/test_private_audio.py` guards this). Any new code that sends song audio
anywhere outside our infra must check the flag. Master bounces live as `songs`
rows with `kind='master'`, `catalog_song_id`, `library_id` and no project.

## Lyrics (sung audio — align known text, don't transcribe it)

For music, ASR is the wrong tool: it mishears lyrics, drops lines under loud
instrumentation, and loops on repeated refrains. Send the lyrics you already
have to `POST /api/clips/{id}/align-lyrics {lyrics}` and poll `GET` on the same
path — the worker solves only for timing, so nothing is invented. `result.lines`
is `[{text, start, end, score}]` in clip-local seconds, which drops straight onto
a timeline text track via `add_text`. Write the sheet as *performed* (repeat the
chorus as many times as the take does). See `docs/lyric_alignment.md`.

## Music bed / multi-angle (lay a song master under the cut)

For a performance shot from several angles with a clean master (desk/DAW mix
of the same take), don't sync by hand:

1. **Upload the master**: project page → "Upload song / audio master", or
   `POST /api/projects/[id]/songs {filename, contentType}` → PUT the file to
   `uploadUrl` → `POST /api/songs/[id]/complete {durationSecs?}`.
2. **Sync is automatic**: `/complete` creates one full-clip `clip_alignments`
   row per clip and runs the Modal worker (re-run: `POST /api/songs/[id]/sync`).
   It tries a same-take fast path (`modal/song_sync.py`: onset xcorr +
   attack-curve refinement, re-measured in 5 windows) and falls back to
   chroma-DTW (`method: "dtw"`, approximate). `GET /api/projects/[id]/songs`
   lists each clip's `offset` (song_t = clip_t + offset), `confidence`, and
   `drift_ms`; `drift_warning` (> 40 ms) = a different take, lip-sync will wander.
3. **Set the bed**: `POST /api/stories/[id]/music {song_id}` with no
   `song_start` lip-syncs the bed to the cut's first clip from its sync
   (`song_start_source: "first_clip"`); pass `song_start` to pin it. Re-anchor
   to another clip with `POST /api/stories/[id]/lipsync {item_id}`. The bed
   plays continuously; video items cut freely over it. Other angles stay in
   sync only if their `src_start` is consistent with their own offset
   (src_start_B = src_start_A + offset_A − offset_B at the same output time),
   which is not yet automatic.
4. **Lyrics against the master**: `POST /api/songs/[id]/align-lyrics {lyrics}`
   → poll `GET` → `result.lines` in **song time** →
   `POST /api/stories/[id]/lyric-captions {alignment_id}` converts
   (`output_t = song_t − song_start`), adds `add_text` captions, re-renders
   (`dry_run: true` to preview the ops). See `docs/lyric_alignment.md`.

## Multicam song view (every phone angle of a take, on the master)

`/catalog/{song_id}/angles` plays the song's newest `kind='master'` bounce and
every synced phone video of a take over it (`clip_alignments` spans + the
`clip_songs.take`); tap a phone to switch, "All" for a grid. Videos play from
540p proxies (`clips.proxy_r2_key`, Modal `proxy_backfill`, hourly). Data API:
`GET /api/catalog/songs/{id}/angles`. See `docs/multicam.md`.

## Transcripts (match overlay copy to what's said)

`GET /api/projects/[id]/transcript` → `{words:[{text, global_start/end,
local_start/end, source, …}]}`. Filter by `source` (filename); `local_*` are
times within that clip — use them directly for range `start`/`end` and overlay
`in`/`out`.

## Cross-project search → cut (query→cut workflow)

Full loop for "find me a clip about X anywhere in my library and cut it in" —
no project name needed. `GET /api/search` is documented in the OpenAPI spec
(`web/src/app/api/openapi.json` → `SearchQuery`/`SearchResponse`, `tags:
["search"]`) alongside the perception tools; see `docs/cross_project_search.md`
for the full response shape and ranking notes.

1. **Search** the whole library (all projects, RLS-scoped to the caller):
   `GET /api/search?q=<verbal query>&limit=20` →
   `{query, terms, count, results:[{clip_id, project, project_id, filename,
   kind, timestamp, snippet, score}]}`. One hit per clip — its best-matching
   moment.
2. **Take** a hit's `clip_id` + `timestamp` directly — no extra lookup. `kind`
   tells you what matched (`transcript` word, whole-clip
   `visual_description`, or a timestamped `highlight` beat); `timestamp` is
   clip-local seconds (null only for a whole-clip `visual_description` match).
3. **Insert cross-project**: `POST /api/stories/[id]/edit` with an
   `insert_clip` op carrying that `clip_id` (the hit's `project_id` need not be
   the story's home project — this is exactly the Tier 1 cross-project
   reference in `docs/cross_project_editing.md`):
   ```json
   {"ops": [{"op": "insert_clip", "index": 1,
             "clip_id": "<hit.clip_id>",
             "source": "<hit.filename> (label only)",
             "src_start": <hit.timestamp - 3>, "src_end": <hit.timestamp + 3>}]}
   ```
   Pick a `src_start`/`src_end` window around `timestamp` (a few seconds either
   side, or tighten to the transcript line's exact bounds — see Transcripts
   above).
4. **Render**: `POST /api/stories/[id]/render {}` (empty body re-renders the
   current `timeline_json`) → poll `GET /api/stories/[id]/signed-url` for the
   `download_url`.

### Worked example (real query against the live prod library, 2026-07-05)

`GET /api/search?q=ceiling&limit=5` against this project's live API returned,
top hit:

```json
{"clip_id": "253defde-dd5b-4d2b-9674-72d6d1b73b62",
 "project": "Hanging panels", "project_id": "934327ab-eab5-4f01-9026-b8f941dededd",
 "filename": "IMG_6662.mp4", "kind": "transcript", "timestamp": 16.02,
 "snippet": "decided i think it's the ceiling oh you've decided yeah whoa",
 "score": 15}
```

That was turned into a cross-project timeline item and actually rendered, into
a **different** project ("Testing panels", `dc4a436d-…`) that has never
contained this clip:

```json
{"op": "insert_clip", "index": 1,
 "clip_id": "253defde-dd5b-4d2b-9674-72d6d1b73b62",
 "source": "IMG_6662.mov (Hanging panels, cross-project via search)",
 "src_start": 13.0, "src_end": 19.0}
```

`POST /api/stories/[id]/edit` returned the timeline with both items (one local
clip from "Testing panels", one foreign clip resolved purely by `clip_id`);
`POST /api/stories/[id]/render {}` rendered it and `GET
/api/stories/[id]/signed-url` served a working `output.mp4` (a 2-clip, ~11s
cut) — proving the full query → discover → cut loop end to end without ever
naming the source project.

### Agent tool wiring (blocked on #81)

The perception tools (`GET /api/clips/{id}/frames`, `POST
/api/clips/{id}/describe`, `GET /api/clips/{id}/contact-sheet`) are not yet
registered as Anthropic-SDK tool definitions inside the in-product
`generate_stories` loop (`modal/app.py`) — that wiring is tracked in #81 and is
still open as of this writing; `generate_stories` currently only exposes a
single `propose_stories` tool. Once #81 lands and that tool-calling mechanism
exists, add a `search_library` tool alongside `look_at_frames` /
`describe_range` / `contact_sheet` there, calling `GET /api/search` the same
way this doc's steps 1–2 do, so a generation round can discover foreign clips
mid-run instead of only quoting from its own project's transcript. Until then,
this query→cut loop is available to any agent driving the REST API directly
(as this section documents), just not to the automated `generate_stories`
worker.

## Making cuts — editorial workflow (don't edit blind)

**#1 rule: a cut is audio + picture, but you only get the audio (transcript)
for free.** Ground every cut in what's actually *on screen*, not just what's
said. The recurring failure mode is picking great lines and trusting the
visuals to follow — they don't (a cat blocks the shot, the camera is on the DAW
screen instead of the face, it's a blurry pan, it's sideways/letterboxed).

### Visual info sources (cheap → ground truth)
1. **Transcript** — `GET /api/projects/[id]/transcript`: per-word
   `local_start/end` + `source`. *What's said and when.* Use for line
   boundaries — never cut mid-sentence; include the comeback/payoff of a joke.
2. **Per-clip summary** — `clips.visual_description` / the `context` analysis:
   1–3 sentence "what's in this clip." Coarse.
3. **Timestamped beats** — the `with_transcript` analysis `result.highlights`:
   `{time, kind, description, expression, tone}` per moment (e.g. *"195s — soft
   affectionate smile as he's called perfect"*). This is how you *find* the
   face-zoom / reaction / gag by time.
4. **Interactive perception tools (roadmap §1.3)** — the ground truth, on demand.
   Address a clip by its `id` (clip uuid); all are API-key callable and cached by
   their params (a repeat is a cache hit). Prefer these over the old
   render→download→`imageio-ffmpeg`-extract dance:
   - `GET /api/clips/{id}/contact-sheet?start=&end=&cols=&rows=` (default 4×4) →
     one tiled jpeg with timestamps burned in → returns a signed `url`; download
     and **Read** it. Best first look at a window.
   - `GET /api/clips/{id}/frames?t=&n=&interval=` → N frames → `frames:[{t, url}]`
     (signed); download a `url` and **Read** it to confirm one exact moment.
   - `POST /api/clips/{id}/describe {start, end, question?}` → Gemini Flash on
     just that sub-range (sharper than the coarse whole-clip analysis on long
     clips) → `{answer}`.
   Do this *before* finalizing. (The old whole-clip analysis is still in
   `result.highlights`; these tools let you zoom in where it's coarse.)

### Workflow
1. **Broad:** clip list + durations + visual summaries + transcripts → get the
   story/arc.
2. **Detailed:** highlights + exact line timings → list candidate beats w/ times.
3. **Look:** `GET /api/clips/{id}/contact-sheet` over the candidate window → Read
   the tiled image; `describe` a sub-range or pull `frames` where unsure → keep
   beats whose *picture* works, fix/replace the rest.
4. **Build → render → spot-check** the changed regions by frame → refine.
5. **Deliver** the signed `download_url` as a clickable Markdown link.

### Editorial principles (learned the hard way)
- **Audio and picture must agree.** A great line over the wrong frame is
  nonsense; quick-cutting between unrelated moments multiplies it. Simple +
  coherent > clever + scattered.
- **Complete the beat.** Include the payoff (*"…for the gram?"* needs *"…it
  looks passable / oh I hate that"*). Don't start or end mid-phrase.
- **Mind aspect.** Mixed 3:4 + 9:16 sources letterbox each other in one frame.
  The render auto-fits a *uniform* aspect; for mixed projects group by aspect or
  accept bars. Verify with `cropdetect`.
- **Structure:** hook (name the thing) → problem → comedy → payoff → outro/CTA.
- Match overlay copy to the transcript; keep overlays sparse on quick cuts.

### Capabilities to reach for
- Edit formats: `ranges_json` (simple trims + overlays) or `timeline_json` via
  the **edit API** — `POST /api/stories/[id]/edit` ops (`set_speed`, `set_mute`,
  `set_transition`, `trim`, `insert_blank`, `add_text`, …). See
  `docs/timeline_editing.md`.
- Per-clip knobs: `crop` (zoom/reframe — close-ups from a wide), `speed` 0.25–20× (slow-mo / fast / **time-lapse**), `mute`
  (silent time-lapse), `audio_fx` (echo/reverb), `overlay` drawtext cards,
  `blank` black cards.
- **Time-lapse:** high `speed` + `mute` = clean silent fast-motion. Or a
  "jump-cut" time-lapse: string many ~0.5 s snippets across the action (works
  with `ranges_json` alone — no speed needed).

### Verify, don't trust the plan
- `cropdetect` → no unwanted letterbox. `volumedetect` → `mute` is really
  silent. Frame extraction → the picture is what you think. Sanity-check the
  rendered output every time.

### Tools / interfaces
- **Data:** the app REST API (Bearer `lsk_…`) covers reads
  (projects/clips/visual/transcript) *and* writes (create story, render, edit
  ops) — prefer it; it's resilient when the Supabase MCP connector is flaky.
- **Frames (source footage):** `GET /api/clips/{id}/contact-sheet` or `/frames`
  → download the signed `url` → Read the image; `POST /api/clips/{id}/describe`
  for a Gemini read of a sub-range. (Only fall back to render→`signed-url`→
  download→`imageio-ffmpeg` extract when you need to inspect a *rendered* cut.)
- **Deliver:** the signed `download_url` as a one-click Markdown link.

## Usage logging (api_events)

Every API route is exported through `withUsage(...)` (`web/src/lib/usage/log.ts`)
and every Modal worker / scheduled job has `@_job_usage("<kind>")` under its
`@app.function`. **New routes must use the wrapper** —
`export const GET = withUsage("/api/<path>", "GET", handleGET);` — or CI
(`npm run check:usage`) fails; new workers should get the decorator. Details,
privacy rules and the summary endpoint: `docs/usage_logging.md`.

## Gotchas

- **Cloudflare R2 MCP** `r2_buckets_list` → 403 (token lacks R2 perms); read
  objects via the app's signed URLs instead.
- **Ephemeral container:** commit + push or lose local edits (DB/R2 persist).
- **Deploy reality:** Modal renders from whatever's on `main` (deploy-modal.yml).
  Check `mcp__github__actions_list resource_id=deploy-modal.yml` for the
  deployed commit before assuming a branch's `modal/` is what's live.

## Tags + the librarian (daily digest)

Clips carry hierarchical tags (`tags`, `clip_tags`; moments = tags with a time
range). The **librarian is a Claude agent** (a daily scheduled task), not code:
it reads `GET /api/librarian/queue`, writes `POST /api/librarian/runs`, and
posts a digest in the project chat. Its tags go live by default; people
correct via `POST /api/librarian/runs/{id}/review` or `/api/clip-tags/{id}`.
Lifecycle, routes and the run checklist: `docs/librarian.md`.

## Dropbox ingest (auto-import from a connected Dropbox)

Each person connects their own Dropbox on **Settings → Dropbox**
(`/settings/dropbox`). The Dropbox app uses **App folder** access (Jacob chose
this over Full Dropbox for privacy), so the token only sees `Apps/LyricSync`.
On iOS, Apps/ shows in the Files app only with Dropbox's *classic* Files
integration (Dropbox app → Account → Settings → Native Files.app integration).
Ingest lists, copies and (relay) deletes only inside the source's
`folder_path`, relative to that root (default `""` = whole app folder;
`DROPBOX_WATCH_FOLDER` overrides for new connections). Blackmagic `Proxy/` files are skipped; byte-identical re-uploads
(`x (1).mov`) dedupe on `content_hash` and are freed in relay mode. Flow: Dropbox webhook `POST /api/webhooks/dropbox`
(HMAC-checked) or Modal's 15-minute `dropbox_poll` → `POST
/api/integrations/dropbox/poll` → `web/src/lib/dropbox/sync.ts` lists changes
from the stored cursor, records each file in `ingest_items` (deduped per
source on `content_hash`), and sends each new video to Modal `ingest_copy`
→ `_ingest_worker` (stream download → R2 multipart → clip row →
`_transcribe_worker`). Retention `relay` deletes the Dropbox file after a
verified copy; `keep` leaves it. Clips land in the chosen project or an
auto-created "Inbox". Env: `DROPBOX_APP_KEY` / `DROPBOX_APP_SECRET` (Vercel);
`MODAL_INGEST_URL` optional (derived from `MODAL_TRANSCRIBE_URL`).
**Zips** (e.g. Google Takeout, which Dropbox can't extract over ~1 GB) are
unpacked by the worker (`modal/ingest_archive.py`): only videos become clips
(one `ingest_items` row each, deduped on the video's sha256), capture time from
Takeout JSON sidecars; the zip is relay-deleted only if every video succeeded;
a zip with no videos is left in place. Each Takeout part is its own complete zip.
After the last clip in a project finishes transcribing, the worker calls
`/api/projects/{id}/merge` itself (webhook secret) — no browser needed. Debug:
`select * from ingest_items order by created_at desc`.
