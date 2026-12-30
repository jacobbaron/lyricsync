import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth/resolve";
import { TAG_KINDS, loadTags, pathOf, resolveTagPath } from "@/lib/librarian/tags";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── GET /api/clips/{id}/tags ────────────────────────────────────────────────
// A clip's tags (approved and proposed; ?include_rejected=1 adds rejected)
// with full paths, plus its song links.
async function handleGET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { supabase } = auth;
  const includeRejected = new URL(request.url).searchParams.get("include_rejected") === "1";

  const { data: clip } = await supabase.from("clips").select("id, library_id, filename").eq("id", id).maybeSingle();
  if (!clip) return NextResponse.json({ error: "Clip not found" }, { status: 404 });

  let q = supabase
    .from("clip_tags")
    .select("id, tag_id, start_s, end_s, region, note, status, source, confidence, evidence, run_id, reviewed_by, reviewed_at, created_at")
    .eq("clip_id", id)
    .order("start_s", { ascending: true, nullsFirst: true });
  if (!includeRejected) q = q.neq("status", "rejected");
  const [{ data: rows, error }, tags, songs] = await Promise.all([
    q,
    loadTags(supabase, clip.library_id),
    supabase
      .from("clip_songs")
      .select("id, song_id, start_s, end_s, method, confidence, evidence, status, catalog_songs(title)")
      .eq("clip_id", id)
      .neq("status", includeRejected ? "__none__" : "rejected"),
  ]);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const byId = new Map(tags.map((t) => [t.id, t]));
  return NextResponse.json({
    clip_id: id,
    filename: clip.filename,
    tags: (rows ?? []).map((r) => {
      const t = byId.get(r.tag_id);
      return { ...r, path: t ? pathOf(t, byId) : null, kind: t?.kind ?? null, tag_status: t?.status ?? null };
    }),
    songs: (songs.data ?? []).map((s) => {
      const cs = (Array.isArray(s.catalog_songs) ? s.catalog_songs[0] : s.catalog_songs) as { title: string } | null;
      const { catalog_songs: _c, ...rest } = s;
      void _c;
      return { ...rest, title: cs?.title ?? null };
    }),
  });
}

// ── POST /api/clips/{id}/tags ───────────────────────────────────────────────
// Tag a clip outside a digest. A person's tag (default) is stored 'approved',
// source 'human'. as_agent: true stores it source 'agent', 'approved' (live,
// unreviewed) unless propose: true, which keeps it 'proposed'.
// `tag` is a path; missing segments are created. Re-tagging a whole-clip tag
// that already exists updates it instead of duplicating.
const AddBody = z.object({
  tag: z.string().trim().min(1).max(300),
  kind: z.enum(TAG_KINDS).optional(),
  start_s: z.number().min(0).nullable().optional(),
  end_s: z.number().min(0).nullable().optional(),
  note: z.string().max(1000).optional(),
  confidence: z.number().min(0).max(1).optional(),
  evidence: z.string().max(2000).optional(),
  as_agent: z.boolean().optional(),
  propose: z.boolean().optional(),
  run_id: z.string().uuid().optional(),
  /** Where in the frame (fractions of the display frame), for a face tapped on
   * a paused frame. Needs start_s. */
  region: z
    .object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0).max(1), h: z.number().min(0).max(1) })
    .optional(),
});

async function handlePOST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const parsed = AddBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body", issues: parsed.error.issues }, { status: 400 });
  }
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { supabase, ownerEmail } = auth;
  const b = parsed.data;
  const agent = !!b.as_agent;

  const { data: clip } = await supabase.from("clips").select("id, library_id").eq("id", id).maybeSingle();
  if (!clip) return NextResponse.json({ error: "Clip not found" }, { status: 404 });
  try {
    const tags = await loadTags(supabase, clip.library_id);
    const { tag } = await resolveTagPath(supabase, clip.library_id, tags, b.tag, {
      kind: b.kind,
      createdBy: agent ? "librarian" : ownerEmail,
      status: agent && b.propose ? "proposed" : "active",
    });
    const now = new Date().toISOString();
    const fields = {
      note: b.note ?? null,
      confidence: b.confidence ?? null,
      evidence: b.evidence ?? null,
      status: agent && b.propose ? "proposed" : "approved",
      source: agent ? "agent" : "human",
      ...(agent ? {} : { reviewed_by: ownerEmail, reviewed_at: now }),
    };
    if (!agent) {
      // A person using a proposed tag makes it (and its parents) real.
      const byId = new Map(tags.map((t) => [t.id, t]));
      const chain: string[] = [];
      for (let cur = byId.get(tag.id); cur; cur = cur.parent_id ? byId.get(cur.parent_id) : undefined) {
        if (cur.status === "proposed") chain.push(cur.id);
      }
      if (chain.length) await supabase.from("tags").update({ status: "active" }).in("id", chain);
    }
    if (b.start_s == null) {
      const { data: existing } = await supabase
        .from("clip_tags").select("id, status").eq("clip_id", id).eq("tag_id", tag.id).is("start_s", null).maybeSingle();
      if (existing) {
        // The agent never overrides a person's decision.
        if (agent) return NextResponse.json({ clip_tag_id: existing.id, status: existing.status, unchanged: true });
        const { error } = await supabase.from("clip_tags").update(fields).eq("id", existing.id);
        if (error) throw new Error(error.message);
        return NextResponse.json({ clip_tag_id: existing.id, status: fields.status });
      }
    }
    const { data, error } = await supabase
      .from("clip_tags")
      .insert({
        clip_id: id,
        tag_id: tag.id,
        start_s: b.start_s ?? null,
        end_s: b.end_s ?? null,
        region: b.start_s != null ? (b.region ?? null) : null,
        run_id: b.run_id ?? null,
        created_by: agent ? "librarian" : ownerEmail,
        ...fields,
      })
      .select("id, status")
      .single();
    if (error) throw new Error(error.message);
    return NextResponse.json({ clip_tag_id: data.id, status: data.status }, { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

export const GET = withUsage("/api/clips/[id]/tags", "GET", handleGET);
export const POST = withUsage("/api/clips/[id]/tags", "POST", handlePOST);
