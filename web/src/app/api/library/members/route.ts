import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth/resolve";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── POST /api/library/members ───────────────────────────────────────────────
// Add (or change the role of) a member by the email they sign in with. Only a
// library owner may do this; RLS enforces it.
const Body = z.object({
  library_id: z.string().uuid(),
  email: z.string().trim().toLowerCase().email(),
  role: z.enum(["owner", "editor", "viewer"]).default("editor"),
});

async function handlePOST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body", issues: parsed.error.issues }, { status: 400 });
  }
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data, error } = await auth.supabase
    .from("library_members")
    .upsert(parsed.data, { onConflict: "library_id,email" })
    .select("library_id, email, role")
    .single();
  if (error) {
    const status = error.code === "42501" ? 403 : 500;
    return NextResponse.json({ error: error.message }, { status });
  }
  return NextResponse.json({ member: data }, { status: 201 });
}

// ── DELETE /api/library/members?library_id=&email= ──────────────────────────
async function handleDELETE(request: Request) {
  const url = new URL(request.url);
  const libraryId = url.searchParams.get("library_id");
  const email = url.searchParams.get("email")?.trim().toLowerCase();
  if (!libraryId || !email) {
    return NextResponse.json({ error: "library_id and email are required" }, { status: 400 });
  }
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (email === auth.ownerEmail.toLowerCase()) {
    return NextResponse.json({ error: "You can't remove yourself" }, { status: 400 });
  }
  const { error, count } = await auth.supabase
    .from("library_members")
    .delete({ count: "exact" })
    .eq("library_id", libraryId)
    .eq("email", email);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!count) return NextResponse.json({ error: "Member not found" }, { status: 404 });
  return new NextResponse(null, { status: 204 });
}

export const POST = withUsage("/api/library/members", "POST", handlePOST);
export const DELETE = withUsage("/api/library/members", "DELETE", handleDELETE);
