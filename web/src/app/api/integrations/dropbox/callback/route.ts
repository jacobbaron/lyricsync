import { after, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { resolveAuth } from "@/lib/auth/resolve";
import { createServiceClient } from "@/lib/supabase/service";
import {
  checkState,
  dropboxConfig,
  exchangeCode,
  getCurrentAccount,
  normalizeFolder,
  redirectUri,
} from "@/lib/dropbox/client";
import { syncSource } from "@/lib/dropbox/sync";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// GET /api/integrations/dropbox/callback?code=&state= — finish OAuth, store the
// refresh token, and run a first sync (anything already in the folder is
// picked up).
async function handleGET(request: Request) {
  const url = new URL(request.url);
  const origin = url.origin;
  const back = (q: string) => NextResponse.redirect(`${origin}/settings/dropbox?${q}`);

  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.redirect(`${origin}/login`);
  const cfg = dropboxConfig();
  if (!cfg) return back("error=not_configured");

  if (url.searchParams.get("error")) return back("error=denied");
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state") ?? "";
  const nonce = (await cookies()).get("dbx_oauth_nonce")?.value;
  if (!code || !checkState(state, nonce, auth.ownerEmail, cfg.appSecret)) {
    return back("error=bad_state");
  }

  let sourceId: string;
  try {
    const tok = await exchangeCode(code, redirectUri(origin));
    if (!tok.refresh_token) throw new Error("Dropbox returned no refresh token");
    const account = await getCurrentAccount(tok.access_token);

    const sb = createServiceClient();
    const { data: existing } = await sb
      .from("ingest_sources")
      .select("id, owner, folder_path")
      .eq("provider", "dropbox")
      .eq("account_id", account.account_id)
      .maybeSingle();
    if (existing && existing.owner !== auth.ownerEmail) {
      return back("error=account_in_use");
    }
    const fields = {
      owner: auth.ownerEmail,
      provider: "dropbox",
      account_id: account.account_id,
      account_email: account.email ?? null,
      account_name: account.name?.display_name ?? null,
      refresh_token: tok.refresh_token,
      enabled: true,
      last_error: null,
      // Re-connecting (possibly with a different Dropbox app) starts a fresh
      // listing. The folder defaults to the app folder root ("") unless
      // DROPBOX_WATCH_FOLDER is set (only meaningful for a Full Dropbox app).
      cursor: null,
      folder_path:
        (existing?.folder_path as string | undefined) ||
        normalizeFolder(process.env.DROPBOX_WATCH_FOLDER ?? ""),
    };
    const { data: row, error } = existing
      ? await sb.from("ingest_sources").update(fields).eq("id", existing.id).select("id").single()
      : await sb.from("ingest_sources").insert(fields).select("id").single();
    if (error || !row) throw new Error(error?.message ?? "could not save connection");
    sourceId = row.id as string;
  } catch (err) {
    console.error("[dropbox] callback failed:", err);
    return back("error=exchange_failed");
  }

  after(async () => {
    const r = await syncSource(createServiceClient(), sourceId);
    console.log("[dropbox] first sync", JSON.stringify(r));
  });

  const res = back("connected=1");
  res.cookies.delete({ name: "dbx_oauth_nonce", path: "/api/integrations/dropbox" });
  return res;
}

export const GET = withUsage("/api/integrations/dropbox/callback", "GET", handleGET);
