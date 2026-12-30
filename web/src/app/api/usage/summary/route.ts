import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth/resolve";
import { operatorEmails } from "@/lib/auth/access";
import { createServiceClient } from "@/lib/supabase/service";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// ── GET /api/usage/summary ──────────────────────────────────────────────────
// How the API and background jobs were used over the last ?days=N (default 7,
// max 90): calls/errors/latency per route, callers, job runtimes, slowest
// routes, top errors, edit-op and option-value counts, common call sequences,
// repeated calls (polling), and the busiest sessions. Built by the SQL
// function api_usage_summary (migration 20261230230000_api_usage.sql) from
// api_events. Operator only (ALLOWED_EMAIL), since it spans every user.
// See docs/usage_logging.md.
async function handleGET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!operatorEmails().includes(auth.ownerEmail.trim().toLowerCase())) {
    return NextResponse.json({ error: "Operator only" }, { status: 403 });
  }
  const url = new URL(request.url);
  const days = Math.min(Math.max(Number(url.searchParams.get("days") ?? 7) || 7, 1), 90);
  const { data, error } = await createServiceClient().rpc("api_usage_summary", { p_days: days });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}

export const GET = withUsage("/api/usage/summary", "GET", handleGET);
