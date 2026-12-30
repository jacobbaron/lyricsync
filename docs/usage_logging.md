# API usage logging

Every API call and every Modal background job writes one row to
`public.api_events`, so we can see which endpoints get used, by whom, how fast,
how often they fail, and which calls tend to follow each other. The goal is
designing the API better (e.g. "an agent makes 12 calls to do one edit" → a
missing endpoint), not monitoring people.

## What is recorded

| column | example | notes |
|---|---|---|
| `source` | `api` / `job` | |
| `route` | `/api/stories/[id]/edit`, `job:render` | route *pattern*, not the raw URL |
| `method`, `status`, `duration_ms` | `POST`, `200`, `412` | jobs: `JOB`, 200 ok / 500 failed |
| `caller_kind` | `browser`, `api_key`, `modal`, `dropbox`, `cron`, `anonymous`, `worker` | from the auth used |
| `client`, `session_id` | `claude-code`, `<session id>` | optional caller headers, below |
| `user_email`, `api_key_id` | | who, when signed in / using a key |
| `ua_family` | `curl`, `browser-mobile` | coarse; the full User-Agent is not kept |
| `ids` | `{"story": "…"}` / `{"clip_id": "…"}` | ids from the path (API) or `*_id` args (jobs) |
| `options` | `{"body_keys": [...], "query_keys": [...], "ops": ["set_crop"], "values": {"variant": "editorial"}}` | field **names**, edit-op names, and a few allow-listed short labels (`VALUE_KEYS` in `web/src/lib/usage/extract.ts`) |
| `error` | `Story not found` | error message of a 4xx/5xx JSON response (≤300 chars), or the exception for jobs |

**Never recorded:** request/response bodies, lyrics, transcripts, overlay
text, search queries (`q` is recorded as a key name only), audio, the full URL.
`scripts/usage.test.ts` checks this.

Retention: raw rows 90 days; `api_usage_daily` (per day × route × caller ×
client: calls, errors, p50/p95/max ms) is kept forever. Modal
`usage_maintenance` runs `api_usage_maintain()` daily at 04:23 UTC.

Both tables have RLS on with no policies: only the service role reads them.

## Tag your calls (agents, scripts)

Send two optional headers so calls can be grouped by who made them and which
task they belonged to:

```bash
curl -sS -H "Authorization: Bearer $LYRICSYNC_API_KEY" \
  -H "X-LyricSync-Client: claude-code" \
  -H "X-LyricSync-Session: ${CLAUDE_CODE_REMOTE_SESSION_ID:-$CLAUDE_CODE_SESSION_ID}" \
  "$BASE/api/..."
```

Use `librarian` as the client for the daily librarian run. Untagged calls are
still logged; the summary groups them into sessions by caller with < 10 min gaps.
Every API response carries an `x-request-id` header (send your own to set it).

## How it works

- **Web**: each `app/api/**/route.ts` exports its handlers as
  `export const POST = withUsage("/api/…", "POST", handlePOST)`
  (`web/src/lib/usage/log.ts`). The row is inserted with `after()`, so it adds
  no latency and a failed insert only logs a warning. `resolveAuth` tells the
  wrapper who the caller is (AsyncLocalStorage, `web/src/lib/usage/context.ts`).
  CI runs `npm run check:usage`, which fails if a route isn't wrapped or its
  route string doesn't match its path. `USAGE_LOGGING=off` disables it.
- **Modal**: `@_job_usage("<kind>")` sits under `@app.function` on every
  `_*_worker` and scheduled job in `modal/app.py`. Join a job to the API call
  that queued it by the shared id (`ids->>'story'` = `ids->>'story_id'`) and time.

## Reading it

- `GET /api/usage/summary?days=7` (operator only) → totals, per-route
  calls/errors/p50/p95, callers, jobs, slowest routes, top errors, edit-op and
  option-value counts, common `from → to` sequences, repeated calls (polling),
  busiest sessions. SQL: `api_usage_summary()` in
  `supabase/migrations/20261230230000_api_usage.sql`.
- A weekly Claude digest posts the highlights in the project chat.
- Ad hoc: Supabase MCP `execute_sql`, e.g.
  `select route, count(*) from api_events where ts > now() - interval '1 day' group by 1 order by 2 desc;`
