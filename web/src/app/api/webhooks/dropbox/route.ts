import { after, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { dropboxConfig, verifyWebhookSignature } from "@/lib/dropbox/client";
import { syncAccounts } from "@/lib/dropbox/sync";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// GET — Dropbox's one-time verification: echo the challenge.
async function handleGET(request: Request) {
  const challenge = new URL(request.url).searchParams.get("challenge") ?? "";
  return new NextResponse(challenge, {
    headers: { "Content-Type": "text/plain", "X-Content-Type-Options": "nosniff" },
  });
}

// POST — "something changed for these accounts". Verify the signature, answer
// at once (Dropbox wants < 10 s), and sync those accounts after the response.
async function handlePOST(request: Request) {
  const cfg = dropboxConfig();
  if (!cfg) return NextResponse.json({ error: "not configured" }, { status: 503 });

  const body = await request.text();
  if (!verifyWebhookSignature(body, request.headers.get("x-dropbox-signature"), cfg.appSecret)) {
    return NextResponse.json({ error: "bad signature" }, { status: 403 });
  }
  let accounts: string[] = [];
  try {
    const parsed = JSON.parse(body) as { list_folder?: { accounts?: string[] } };
    accounts = parsed.list_folder?.accounts ?? [];
  } catch {
    return NextResponse.json({ error: "bad body" }, { status: 400 });
  }

  after(async () => {
    const r = await syncAccounts(createServiceClient(), accounts);
    console.log("[dropbox] webhook sync", JSON.stringify(r));
  });
  return NextResponse.json({ ok: true });
}

export const GET = withUsage("/api/webhooks/dropbox", "GET", handleGET);
export const POST = withUsage("/api/webhooks/dropbox", "POST", handlePOST);
