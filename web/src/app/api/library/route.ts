import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth/resolve";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── GET /api/library ────────────────────────────────────────────────────────
// The libraries the caller belongs to, with members and roles. The first one
// (oldest) is the default for new songs and uploads.
async function handleGET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data, error } = await auth.supabase
    .from("libraries")
    .select("id, name, created_at, library_members(email, role)")
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({
    you: auth.ownerEmail,
    libraries: (data ?? []).map((l) => ({
      id: l.id,
      name: l.name,
      created_at: l.created_at,
      members: l.library_members ?? [],
    })),
  });
}

// ── PATCH /api/library ──────────────────────────────────────────────────────
// Rename a library (owners/editors).
const Patch = z.object({ id: z.string().uuid(), name: z.string().trim().min(1).max(200) });

async function handlePATCH(request: Request) {
  const parsed = Patch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body", issues: parsed.error.issues }, { status: 400 });
  }
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data, error } = await auth.supabase
    .from("libraries")
    .update({ name: parsed.data.name })
    .eq("id", parsed.data.id)
    .select("id, name")
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Library not found" }, { status: 404 });
  return NextResponse.json({ library: data });
}

export const GET = withUsage("/api/library", "GET", handleGET);
export const PATCH = withUsage("/api/library", "PATCH", handlePATCH);
