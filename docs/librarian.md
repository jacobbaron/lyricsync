# The librarian (tags + daily digest)

The librarian is **a Claude agent, not code**. A daily scheduled Claude task
reads the clips that arrived since its last run, decides tags itself, writes
them through the REST API below, and posts a short digest to the LyricSync
project chat. The app only stores tags and records people's decisions.

## Lifecycle (decided with Jacob, 2026-12-13)

**The librarian's calls go live by default.** Jacob: "if I don't respond,
librarian should go with what they think. I just want to be aware and have the
chance to comment." The digest is for awareness and corrections, not an
approval gate.

A tag on a clip (`clip_tags`):

| state | meaning |
|---|---|
| `approved`, `source: agent`, `reviewed_at` null | live, written by the librarian, not yet seen by a person |
| `approved`, `reviewed_at` set | a person saw it (acknowledged, or added/fixed it) |
| `proposed` | the librarian wants a person to settle it (`propose: true`): a guess it isn't sure of, a new song |
| `rejected` | a person said no. Kept, so the librarian never proposes it again on that clip |

- A tag a person adds is `approved`, `source: human`.
- "Removing" a tag (`DELETE /api/clip-tags/{id}`) rejects it; history is kept.
- A tag may cover a time range (`start_s`/`end_s`) — that's a **moment**
  (e.g. "Moments / Gag, 13:51–14:39, neck rub"), with a `note`.

The taxonomy (`tags`, a tree via `parent_id`, addressed by path
`"Studio build / Acoustic panels / Hanging"`):

| state | meaning |
|---|---|
| `active` | in use. Tags the librarian creates are active unless it proposes them |
| `proposed` | a branch the librarian wants a person to confirm; becomes active once any use is approved |
| `merged` | folded into `merged_into`; its name became an alias there, references still resolve |
| `archived` | retired: hidden, never offered to the librarian again, history kept |

Renaming keeps the old name as an alias. Only people rename, move, merge or
retire tags; the librarian *suggests* those in the digest.

Songs are not tags: they're `clip_songs` rows on catalog songs (see
`docs/song_catalog.md`). The librarian's song links are `confirmed` with
`created_by: librarian`, or `proposed` when unsure.

## API

Send `X-LyricSync-Client: librarian` (and `X-LyricSync-Session: <run date or session id>`) on every call so the run shows up in usage logging (docs/usage_logging.md).

All routes take the app API key (`Authorization: Bearer lsk_…`) or a browser
session, and are scoped to the caller's libraries by RLS.

| route | what |
|---|---|
| `GET /api/librarian/queue` | new clips not yet covered (created after `libraries.librarian_since`, transcript done), each with transcript lines (repeats collapsed), visual summary + beats, session neighbours (±2 h), current tags, song links and lyric-overlap song candidates; plus the taxonomy, song catalog and recent human corrections. `?backlog=1` includes older clips; `?limit=`; `?clip_ids=a,b`. `waiting_for_transcript` = clips still processing. |
| `POST /api/librarian/runs` | record a pass: `{clip_ids, digest, model, tokens_in, tokens_out, cost_usd, tags:[{clip_id, tag (path), kind?, definition?, start_s?, end_s?, note?, confidence?, evidence?, propose?}], songs:[{clip_id, song_id, method, confidence?, evidence?, propose?}], descriptions:[{clip_id, description, reason?}], dry_run?}`. Missing path segments are created. Marks `clip_ids` covered. Skips whole-clip tags a clip already has (so rejections stick). `descriptions` rewrite `clips.visual_description` (source `librarian`), never over a person's; before/after is kept on the run (`librarian_runs.descriptions`). |
| `GET /api/librarian/runs[?status=open]`, `GET /api/librarian/runs/{id}` | runs; one run's tags/songs grouped by clip |
| `POST /api/librarian/runs/{id}/review` | a person's response: `{acknowledge?, approve_all?, approve:[], reject:[], approve_songs:[], reject_songs:[], add:[{clip_id, tag, kind?, start_s?, end_s?, note?}]}` |
| `GET /api/tags` | the taxonomy tree: `{library_id, tags: [{id, parent_id, name, kind, definition, aliases, status, merged_into, path, approved_count, proposed_count, children}]}` |
| `POST /api/tags` | create a tag by path `{path, kind?, definition?, aliases?, propose?}` |
| `GET/PATCH /api/tags/{id}` | a tag and its clips / rename, move (`parent_id`), redefine, aliases, kind, `status: active|archived|proposed` |
| `POST /api/tags/{id}/merge {into}` | merge (clip tags + children move, names become aliases) |
| `GET/POST /api/clips/{id}/tags` | a clip's tags + songs / tag it outside a run (`as_agent`, `propose` for the librarian). A person tapping a face on a paused frame posts a person tag with `start_s`/`end_s` = that time and `region` `{x, y, w, h}` (fractions of the frame). The librarian never sets `region` and never names faces. |
| `PATCH/DELETE /api/clip-tags/{id}` | approve/reject or fix a moment's range/note / reject |

`kind` is one of `topic, activity, video_type, person, pet, place, brand, flag, custom, session`.

A **session** is one shoot or event (a studio day, a gig, a build day), possibly spanning days and phones. Tag every clip of a shoot with one `session` tag (e.g. `Sessions/Q Division session`, kind `session`); the app's Home shows each session as a cover card and `/sessions/<tag id>` lists its clips. Name it for the event, not the date.

## The daily run (what the agent does)

1. `GET /api/librarian/queue`. If `clips` is empty, stop: **post nothing.**
2. Read every clip's context. Tag from what's there, not the filename:
   - **What it is:** a topic path (Music / Studio build / SLL Creative …),
     activity (performance, vocal tracking, mixing, process/how-to, market prep),
     video type (candid, performance, to-camera, skit, b-roll).
   - **Who / where:** people (Jacob, Sydney), pets (George, Penny), place.
   - **Songs:** confirm from lyric overlap, a sung or spoken title, or the
     session (another angle recorded at the same time). New song → `propose`.
   - **Moments** in long clips: the gags, payoffs and self-contained stories,
     with ranges and a one-line note.
   - **Flags:** `Flags / No real speech` when the transcript is ASR invention
     (loops, phantom outros, text that doesn't match the visuals),
     `Flags / Duplicate`, `Flags / Test clip`.
   - Reuse the existing taxonomy; respect `recent_corrections`. Only invent a
     branch when nothing fits, and give it a `definition`.
   - **Description:** read `visual_summary` against everything above. If it
     misnames or fails to name someone ("a man and a cat" for Jacob and
     George), misses the song, gets the activity wrong, or repeats transcript
     hallucinations, send a corrected 1–2 sentence `descriptions` entry
     (who, doing what, where, which song) with a short `reason`. Leave good
     ones alone, and never touch one whose `visual_summary_source` is `human`.
3. `POST /api/librarian/runs` with everything (tags, songs, descriptions), the digest text and token usage.
4. Post the digest: one short line per clip (what it is + its tags), new tags
   and songs called out, and buttons to look fine / fix something. No reply
   needed for tags to stay.
5. Corrections come back as messages or button presses → the review route.

`libraries.librarian_since` makes everything uploaded before the librarian
started "backlog": the daily run ignores it; the one-time backfill pulls it with
`?backlog=1`, a session at a time.

## Clip descriptions (`clips.visual_description`)

The first description comes from the Gemini visual analysis (`v2`), whose
prompt now carries the library's context (`_load_library_context` in
`modal/app.py`, rendered by `visual.format_library_context`): the project
name, the person/pet/place/brand tags with their definitions, the tags and
songs already confirmed on the clip, the song catalog with lyric excerpts, and
the topic vocabulary. A clip flagged `Flags / No real speech` gets no
transcript in the prompt, so ASR inventions can't leak into it. Adding a
`definition` to a person or pet tag (e.g. what a cat looks like) helps Gemini
tell them apart.

`clips.visual_description_source` records the writer: `gemini`, `librarian`
(a run's `descriptions`) or `human` (`PATCH /api/clips/{id}
{visual_description}`). A Gemini re-analysis only replaces its own or an empty
description; the librarian never replaces a human one.
