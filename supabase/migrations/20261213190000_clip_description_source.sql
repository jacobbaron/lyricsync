-- Who wrote clips.visual_description, so the right writer wins:
--   'gemini'    — the visual-analysis summary (now prompted with library
--                 context: people, pets, songs, tags)
--   'librarian' — the daily librarian rewrote it while tagging
--   'human'     — a person edited it
-- A Gemini re-analysis only replaces its own (or an empty) description, so a
-- librarian or human correction sticks.
alter table public.clips
  add column if not exists visual_description_source text
  check (visual_description_source in ('gemini', 'librarian', 'human'));

update public.clips
   set visual_description_source = 'gemini'
 where visual_description is not null and visual_description_source is null;

-- Description rewrites a librarian run made, with the text they replaced, so a
-- correction can be reviewed or reverted: [{clip_id, before, after, reason}].
alter table public.librarian_runs
  add column if not exists descriptions jsonb not null default '[]'::jsonb;
