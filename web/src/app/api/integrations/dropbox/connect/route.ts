import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth/resolve";
import { authorizeUrl, dropboxConfig, redirectUri, signState } from "@/lib/dropbox/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/integrations/dropbox/connect — start OAuth. Browser session only.
export async function GET(request: Request) {
  const origin = new URL(request.url).origin;
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.redirect(`${origin}/login`);

  const cfg = dropboxConfig();
  if (!cfg) {
    return NextResponse.redirect(`${origin}/settings/dropbox?error=not_configured`);
  }
  const nonce = randomBytes(16).toString("hex");
  const state = signState(nonce, auth.ownerEmail, cfg.appSecret);
  const res = NextResponse.redirect(authorizeUrl(cfg.appKey, redirectUri(origin), state));
  res.cookies.set("dbx_oauth_nonce", nonce, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/api/integrations/dropbox",
    maxAge: 600,
  });
  return res;
}
