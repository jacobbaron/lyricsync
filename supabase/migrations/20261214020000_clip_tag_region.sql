-- Mobile redesign phase 3: tap-to-tag faces. A person tagged on a paused frame
-- keeps where they were in it: {x, y, w, h} as fractions (0-1) of the video's
-- display frame, with start_s/end_s = the frame time. Only people set these
-- (nothing is auto-named); they are the labelled examples any future face
-- matching would learn from.
alter table public.clip_tags add column if not exists region jsonb;
