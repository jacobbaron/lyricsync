import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth/resolve";
import { createServiceClient } from "@/lib/supabase/service";
import { syncAll, syncSource } from "@/lib/dropbox/sync";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// POST /api/integrations/dropbox/poll
//  * x-webhook-secret (Modal's 15-minute schedule): sync every connected source
//    — the safety net for a missed webhook.
//  * signed-in person / API key ("Check now"): sync only their own sources.
async function handlePOST(request: Request) {
  const sb = createServiceClient();
  const secret = request.headers.get("x-webhook-secret");
  const expected = process.env.MODAL_WEBHOOK_SECRET;
  if (secret && expected && secret === expected) {
    return NextResponse.json({ results: await syncAll(sb) });
  }

  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: sources } = await sb
    .from("ingest_sources")
    .select("id")
    .eq("owner", auth.ownerEmail)
    .eq("enabled", true);
  const results = [];
  for (const s of sources ?? []) results.push(await syncSource(sb, s.id as string));
  return NextResponse.json({ results });
}

export const POST = withUsage("/api/integrations/dropbox/poll", "POST", handlePOST);
