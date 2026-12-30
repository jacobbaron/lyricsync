import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth/resolve";
import { createServiceClient } from "@/lib/supabase/service";
import { normalizeFolder } from "@/lib/dropbox/client";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/integrations/dropbox/source — the caller's connection + recent log.
async function handleGET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const sb = createServiceClient();
  const { data: source } = await sb
    .from("ingest_sources")
    .select("id, account_email, account_name, retention, project_id, enabled, folder_path, last_sync_at, last_error, created_at")
    .eq("owner", auth.ownerEmail)
    .eq("provider", "dropbox")
    .maybeSingle();
  if (!source) return NextResponse.json({ connected: false });
  const { data: items } = await sb
    .from("ingest_items")
    .select("id, name, path, size, status, clip_id, error, deleted_from_source, created_at, updated_at, clip:clips(project_id)")
    .eq("source_id", source.id)
    .order("created_at", { ascending: false })
    .limit(50);
  return NextResponse.json({ connected: true, source, items: items ?? [] });
}

const Patch = z.object({
  retention: z.enum(["relay", "keep"]).optional(),
  project_id: z.string().uuid().nullable().optional(),
  enabled: z.boolean().optional(),
  folder_path: z.string().trim().max(500).optional(),
});

// PATCH — change retention / target project / pause.
async function handlePATCH(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = Patch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid body", issues: parsed.error.issues }, { status: 400 });
  }
  if (parsed.data.project_id) {
    // RLS-scoped client: the person must be able to see the project.
    const { data: p } = await auth.supabase
      .from("projects").select("id").eq("id", parsed.data.project_id).maybeSingle();
    if (!p) return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }
  const update: Record<string, unknown> = { ...parsed.data };
  if (parsed.data.folder_path !== undefined) {
    // A different folder needs a fresh listing from scratch.
    update.folder_path = normalizeFolder(parsed.data.folder_path);
    update.cursor = null;
  }
  const sb = createServiceClient();
  const { data, error } = await sb
    .from("ingest_sources")
    .update(update)
    .eq("owner", auth.ownerEmail)
    .eq("provider", "dropbox")
    .select("id, retention, project_id, enabled, folder_path")
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Not connected" }, { status: 404 });
  return NextResponse.json({ source: data });
}

// DELETE — disconnect (revokes the token at Dropbox, best-effort).
async function handleDELETE(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const sb = createServiceClient();
  const { data: source } = await sb
    .from("ingest_sources")
    .select("id, refresh_token")
    .eq("owner", auth.ownerEmail)
    .eq("provider", "dropbox")
    .maybeSingle();
  if (!source) return NextResponse.json({ ok: true });
  try {
    const { refreshAccessToken } = await import("@/lib/dropbox/client");
    const at = await refreshAccessToken(source.refresh_token as string);
    await fetch("https://api.dropboxapi.com/2/auth/token/revoke", {
      method: "POST",
      headers: { Authorization: `Bearer ${at}` },
    });
  } catch (err) {
    console.warn("[dropbox] revoke failed:", err);
  }
  await sb.from("ingest_sources").delete().eq("id", source.id);
  return NextResponse.json({ ok: true });
}

export const GET = withUsage("/api/integrations/dropbox/source", "GET", handleGET);
export const PATCH = withUsage("/api/integrations/dropbox/source", "PATCH", handlePATCH);
export const DELETE = withUsage("/api/integrations/dropbox/source", "DELETE", handleDELETE);
