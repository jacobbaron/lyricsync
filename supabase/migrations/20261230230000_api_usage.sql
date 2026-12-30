-- API usage logging (docs/usage_logging.md).
--
-- api_events: one row per API call (written by web `withUsage`, after the
-- response) and one per Modal background job (`_job_usage` in modal/app.py).
-- Records the shape of a call — route, status, duration, caller, ids, which
-- fields/edit ops were used — never request bodies, lyrics, transcripts or
-- search text. Raw rows are kept 90 days; api_usage_daily keeps a per-day
-- rollup forever. Both are service-role only: RLS is on with no policies, so
-- signed-in users and API keys can't read them through the Data API.

create table if not exists public.api_events (
  id          bigint generated always as identity primary key,
  ts          timestamptz not null default now(),
  source      text not null,             -- 'api' | 'job'
  route       text not null,             -- '/api/stories/[id]/edit' or 'job:render'
  method      text not null,             -- HTTP method, or 'JOB'
  status      int,                       -- HTTP status; jobs: 200 ok / 500 failed
  duration_ms int,
  request_id  text,
  caller_kind text,                      -- browser | api_key | modal | dropbox | cron | anonymous | worker
  client      text,                      -- X-LyricSync-Client (claude-code, librarian, …)
  session_id  text,                      -- X-LyricSync-Session
  user_email  text,
  api_key_id  uuid,
  ua_family   text,                      -- curl | browser | python-httpx | …
  ids         jsonb,                     -- {story: …, clip: …}
  options     jsonb,                     -- {body_keys, query_keys, ops, values}
  error       text
);

create index if not exists api_events_ts_idx on public.api_events (ts desc);
create index if not exists api_events_route_ts_idx on public.api_events (route, ts desc);
create index if not exists api_events_session_idx on public.api_events (session_id, ts) where session_id is not null;

alter table public.api_events enable row level security;
grant select, insert, update, delete on public.api_events to authenticated, service_role;

create table if not exists public.api_usage_daily (
  day         date not null,
  source      text not null,
  route       text not null,
  method      text not null,
  caller_kind text not null default '',
  client      text not null default '',
  calls       int not null,
  errors      int not null,
  total_ms    bigint not null default 0,
  p50_ms      int,
  p95_ms      int,
  max_ms      int,
  primary key (day, source, route, method, caller_kind, client)
);

alter table public.api_usage_daily enable row level security;
grant select, insert, update, delete on public.api_usage_daily to authenticated, service_role;

-- Roll up the last `p_days` complete days (idempotent: recomputes them) and
-- delete raw rows older than 90 days. Run daily by Modal `usage_maintenance`.
create or replace function public.api_usage_maintain(p_days int default 3)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_from date := (now() at time zone 'utc')::date - greatest(p_days, 1);
  v_to   date := (now() at time zone 'utc')::date;
  v_rolled int;
  v_deleted int;
begin
  delete from api_usage_daily where day >= v_from and day < v_to;
  insert into api_usage_daily
    (day, source, route, method, caller_kind, client, calls, errors, total_ms, p50_ms, p95_ms, max_ms)
  select (ts at time zone 'utc')::date, source, route, method,
         coalesce(caller_kind, ''), coalesce(client, ''),
         count(*), count(*) filter (where status >= 400 or status is null),
         coalesce(sum(duration_ms), 0),
         percentile_disc(0.5) within group (order by duration_ms),
         percentile_disc(0.95) within group (order by duration_ms),
         max(duration_ms)
  from api_events
  where ts >= v_from and ts < v_to
  group by 1, 2, 3, 4, 5, 6;
  get diagnostics v_rolled = row_count;

  delete from api_events where ts < now() - interval '90 days';
  get diagnostics v_deleted = row_count;
  return jsonb_build_object('rolled_up_groups', v_rolled, 'deleted_raw', v_deleted, 'from', v_from, 'to', v_to);
end;
$$;

-- Usage report over the last `p_days` days, for GET /api/usage/summary and the
-- weekly digest. "Sessions" are the caller's X-LyricSync-Session when sent;
-- otherwise calls from the same caller/key/email with < 10 min gaps.
create or replace function public.api_usage_summary(p_days int default 7)
returns jsonb language sql stable security definer set search_path = public as $$
with ev as (
  select * from api_events where ts >= now() - make_interval(days => greatest(p_days, 1))
),
api as (select * from ev where source = 'api'),
keyed as (
  select a.*,
         coalesce('s:' || session_id,
                  'k:' || coalesce(api_key_id::text, user_email, caller_kind, '?') || ':' || coalesce(client, '')) as grp
  from api a
),
gapped as (
  select k.*,
         lag(ts) over (partition by grp order by ts) as prev_ts,
         lag(route) over (partition by grp order by ts) as prev_route_raw
  from keyed k
),
sess as (
  select g.*,
         case when prev_ts is not null and ts - prev_ts < interval '10 minutes' then prev_route_raw end as prev_route,
         sum(case when prev_ts is null or ts - prev_ts >= interval '10 minutes' then 1 else 0 end)
           over (partition by grp order by ts) as sess_no
  from gapped g
)
select jsonb_build_object(
  'days', p_days,
  'since', now() - make_interval(days => greatest(p_days, 1)),
  'totals', (select jsonb_build_object(
      'api_calls', count(*) filter (where source = 'api'),
      'api_errors', count(*) filter (where source = 'api' and status >= 400),
      'jobs', count(*) filter (where source = 'job'),
      'job_failures', count(*) filter (where source = 'job' and status >= 400),
      'tagged_sessions', count(distinct session_id)) from ev),
  'by_route', (select coalesce(jsonb_agg(r order by r.calls desc), '[]') from (
      select route, method, count(*) as calls,
             count(*) filter (where status >= 400) as errors,
             percentile_disc(0.5) within group (order by duration_ms) as p50_ms,
             percentile_disc(0.95) within group (order by duration_ms) as p95_ms
      from api group by route, method order by count(*) desc limit 60) r),
  'by_caller', (select coalesce(jsonb_agg(c order by c.calls desc), '[]') from (
      select caller_kind, client, ua_family, count(*) as calls,
             count(distinct route) as routes
      from api group by 1, 2, 3 order by count(*) desc limit 30) c),
  'jobs', (select coalesce(jsonb_agg(j order by j.runs desc), '[]') from (
      select route as job, count(*) as runs,
             count(*) filter (where status >= 400) as failures,
             percentile_disc(0.5) within group (order by duration_ms) as p50_ms,
             percentile_disc(0.95) within group (order by duration_ms) as p95_ms,
             max(duration_ms) as max_ms
      from ev where source = 'job' group by route) j),
  'slowest', (select coalesce(jsonb_agg(s order by s.p95_ms desc), '[]') from (
      select route, method, count(*) as calls,
             percentile_disc(0.95) within group (order by duration_ms) as p95_ms
      from api group by route, method having count(*) >= 3
      order by 4 desc limit 10) s),
  'errors', (select coalesce(jsonb_agg(e order by e.count desc), '[]') from (
      select route, method, status, left(error, 160) as error, count(*) as count
      from ev where status >= 400 group by 1, 2, 3, 4 order by count(*) desc limit 25) e),
  'edit_ops', (select coalesce(jsonb_agg(o order by o.count desc), '[]') from (
      select op, count(*) as count
      from api, jsonb_array_elements_text(coalesce(options->'ops', '[]')) as op
      group by op order by count(*) desc) o),
  'option_values', (select coalesce(jsonb_agg(v order by v.count desc), '[]') from (
      select route, kv.key, kv.value, count(*) as count
      from api, jsonb_each_text(coalesce(options->'values', '{}')) as kv
      group by 1, 2, 3 order by count(*) desc limit 40) v),
  'sequences', (select coalesce(jsonb_agg(q order by q.count desc), '[]') from (
      select prev_route as "from", route as "to", count(*) as count
      from sess where prev_route is not null and prev_route <> route
      group by 1, 2 order by count(*) desc limit 25) q),
  'repeats', (select coalesce(jsonb_agg(q order by q.count desc), '[]') from (
      select route, count(*) as count
      from sess where prev_route = route
      group by 1 order by count(*) desc limit 15) q),
  'busiest_sessions', (select coalesce(jsonb_agg(b order by b.calls desc), '[]') from (
      select grp as session, sess_no, min(ts) as started,
             round(extract(epoch from max(ts) - min(ts)) / 60.0, 1) as minutes,
             count(*) as calls, count(distinct route) as routes,
             max(client) as client, max(caller_kind) as caller_kind
      from sess group by grp, sess_no order by count(*) desc limit 10) b)
);
$$;

revoke all on function public.api_usage_maintain(int) from public, anon, authenticated;
revoke all on function public.api_usage_summary(int) from public, anon, authenticated;
grant execute on function public.api_usage_maintain(int) to service_role;
grant execute on function public.api_usage_summary(int) to service_role;
