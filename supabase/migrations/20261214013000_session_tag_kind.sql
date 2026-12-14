-- Mobile redesign phase 2: a "session" is one shoot or event (a studio day, a
-- gig), possibly spanning days and phones, grouped by a tag of kind 'session'.
-- Home shows each session as a cover card; /sessions/<tag id> is its page.

do $$
declare c text;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.tags'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%kind%'
  loop
    execute format('alter table public.tags drop constraint %I', c);
  end loop;
end $$;

alter table public.tags add constraint tags_kind_check
  check (kind in ('topic', 'activity', 'video_type', 'person', 'pet', 'place', 'brand', 'flag', 'custom', 'session'));

-- The one shoot already tagged as such (Jacob, 2026-12-13: "the whole batch is
-- the Q Division session").
update public.tags set kind = 'session'
where lower(name) = 'q division session' and kind = 'activity';
