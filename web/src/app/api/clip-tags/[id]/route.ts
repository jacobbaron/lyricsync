import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth/resolve";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── PATCH /api/clip-tags/{id} ───────────────────────────────────────────────
// A person's decision on one clip tag: approve / reject, or fix the moment's
// time range or note. Approving activates a proposed tag and its parents.
// ── DELETE /api/clip-tags/{id} ──────────────────────────────────────────────
// "Remove" is a rejection, not a delete, so the librarian won't propose it
// again. (Rows are only really deleted when the clip or tag is.)
const Body = z.object({
  status: z.enum(["approved", "rejected"]).optional(),
  start_s: z.number().min(0).nullable().optional(),
  end_s: z.number().min(0).nullable().optional(),
  note: z.string().max(1000).nullable().optional(),
});

async function decide(request: Request, id: string, body: z.infer<typeof Body>) {
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { supabase, ownerEmail } = auth;
  const patch: Record<string, unknown> = { reviewed_by: ownerEmail, reviewed_at: new Date().toISOString() };
  if (body.status) patch.status = body.status;
  if (body.start_s !== undefined) patch.start_s = body.start_s;
  if (body.end_s !== undefined) patch.end_s = body.end_s;
  if (body.note !== undefined) patch.note = body.note;
  const { data, error } = await supabase
    .from("clip_tags")
    .update(patch)
    .eq("id", id)
    .select("id, clip_id, tag_id, status, start_s, end_s, note, run_id")
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Clip tag not found" }, { status: 404 });

  if (data.status === "approved") {
    const chain: string[] = [];
    let cur: string | null = data.tag_id;
    for (let i = 0; cur && i < 20; i++) {
      const { data: t } = await supabase.from("tags").select("id, parent_id, status").eq("id", cur).maybeSingle();
      if (!t) break;
      if (t.status === "proposed") chain.push(t.id);
      cur = t.parent_id;
    }
    if (chain.length) await supabase.from("tags").update({ status: "active" }).in("id", chain);
  }
  return NextResponse.json({ clip_tag: data });
}

async function handlePATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body", issues: parsed.error.issues }, { status: 400 });
  }
  return decide(request, id, parsed.data);
}

async function handleDELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return decide(request, id, { status: "rejected" });
}

export const PATCH = withUsage("/api/clip-tags/[id]", "PATCH", handlePATCH);
export const DELETE = withUsage("/api/clip-tags/[id]", "DELETE", handleDELETE);
