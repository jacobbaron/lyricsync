import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth/resolve";
import { TAG_KINDS, loadTags, resolveTagPath, type TagRow } from "@/lib/librarian/tags";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── POST /api/librarian/runs/{id}/review ────────────────────────────────────
// A person's response to a digest. The librarian's tags are already live, so
// this is mostly corrections: reject what's wrong, add what's missing.
// Any call marks the tags it touches as seen (reviewed_by), and the run
// 'reviewed' once nothing in it is still 'proposed'.
//   acknowledge          "looks good": stamp every live agent tag in the run as seen
//   approve_all          approve every tag + song link in the run still 'proposed'
//                        (after applying the explicit rejections below)
//   approve / reject     clip_tags ids
//   approve_songs / reject_songs   clip_songs ids
//   add                  tags the person adds ({clip_id, tag path, …}); stored
//                        approved, source 'human'
// Approving a use of a proposed tag activates that tag and its parents. The
// run becomes 'reviewed' once nothing in it is still proposed.
const Body = z.object({
  acknowledge: z.boolean().optional(),
  approve_all: z.boolean().optional(),
  approve: z.array(z.string().uuid()).max(2000).default([]),
  reject: z.array(z.string().uuid()).max(2000).default([]),
  approve_songs: z.array(z.string().uuid()).max(500).default([]),
  reject_songs: z.array(z.string().uuid()).max(500).default([]),
  add: z
    .array(
      z.object({
        clip_id: z.string().uuid(),
        tag: z.string().trim().min(1).max(300),
        kind: z.enum(TAG_KINDS).optional(),
        start_s: z.number().min(0).nullable().optional(),
        end_s: z.number().min(0).nullable().optional(),
        note: z.string().max(1000).optional(),
      }),
    )
    .max(500)
    .default([]),
});

async function handlePOST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body", issues: parsed.error.issues }, { status: 400 });
  }
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { supabase, ownerEmail } = auth;
  const b = parsed.data;
  const now = new Date().toISOString();
  const stamp = { reviewed_by: ownerEmail, reviewed_at: now };

  try {
    const { data: run } = await supabase.from("librarian_runs").select("id, library_id, clip_ids").eq("id", id).maybeSingle();
    if (!run) return NextResponse.json({ error: "Run not found" }, { status: 404 });

    const upd = async (table: "clip_tags" | "clip_songs", ids: string[], status: string) => {
      if (!ids.length) return 0;
      const { data, error } = await supabase
        .from(table)
        .update(table === "clip_tags" ? { status, ...stamp } : { status })
        .in("id", ids)
        .eq("run_id", id)
        .select("id");
      if (error) throw new Error(error.message);
      return (data ?? []).length;
    };

    const rejected = await upd("clip_tags", b.reject, "rejected");
    const songsRejected = await upd("clip_songs", b.reject_songs, songStatus("rejected"));
    let approveIds = b.approve;
    let approveSongIds = b.approve_songs;
    if (b.approve_all) {
      const [{ data: t }, { data: s }] = await Promise.all([
        supabase.from("clip_tags").select("id").eq("run_id", id).eq("status", "proposed"),
        supabase.from("clip_songs").select("id").eq("run_id", id).eq("status", "proposed"),
      ]);
      approveIds = [...new Set([...approveIds, ...(t ?? []).map((r) => r.id)])];
      approveSongIds = [...new Set([...approveSongIds, ...(s ?? []).map((r) => r.id)])];
    }
    const approved = await upd("clip_tags", approveIds, "approved");
    if (b.acknowledge || b.approve_all) {
      const { error } = await supabase
        .from("clip_tags")
        .update(stamp)
        .eq("run_id", id)
        .eq("status", "approved")
        .is("reviewed_at", null);
      if (error) throw new Error(error.message);
    }
    const songsApproved = await upd("clip_songs", approveSongIds, songStatus("approved"));

    // Human additions.
    const tags = await loadTags(supabase, run.library_id);
    const addedIds: string[] = [];
    for (const a of b.add) {
      const { tag } = await resolveTagPath(supabase, run.library_id, tags, a.tag, { kind: a.kind, createdBy: ownerEmail });
      const row = {
        clip_id: a.clip_id,
        tag_id: tag.id,
        start_s: a.start_s ?? null,
        end_s: a.end_s ?? null,
        note: a.note ?? null,
        status: "approved",
        source: "human",
        run_id: id,
        created_by: ownerEmail,
        ...stamp,
      };
      // Re-adding a whole-clip tag that exists (e.g. was rejected) flips it back.
      const { data: existing } = await supabase
        .from("clip_tags")
        .select("id")
        .eq("clip_id", a.clip_id)
        .eq("tag_id", tag.id)
        .is("start_s", null)
        .maybeSingle();
      if (existing && row.start_s == null) {
        const { error } = await supabase.from("clip_tags").update({ status: "approved", source: "human", ...stamp }).eq("id", existing.id);
        if (error) throw new Error(error.message);
        addedIds.push(existing.id);
      } else {
        const { data, error } = await supabase.from("clip_tags").insert(row).select("id").single();
        if (error) throw new Error(error.message);
        addedIds.push(data.id);
      }
    }

    // Activate proposed tags (and their parents) that now have an approved use.
    const { data: approvedRows } = await supabase
      .from("clip_tags")
      .select("tag_id")
      .in("id", [...approveIds, ...addedIds].length ? [...approveIds, ...addedIds] : ["00000000-0000-0000-0000-000000000000"])
      .eq("status", "approved");
    const fresh = await loadTags(supabase, run.library_id);
    const byId = new Map(fresh.map((t) => [t.id, t]));
    const activate = new Set<string>();
    for (const r of approvedRows ?? []) {
      let cur: TagRow | undefined = byId.get(r.tag_id);
      while (cur) {
        if (cur.status === "proposed") activate.add(cur.id);
        cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
      }
    }
    if (activate.size) {
      const { error } = await supabase.from("tags").update({ status: "active" }).in("id", [...activate]);
      if (error) throw new Error(error.message);
    }

    const [{ count: openTags }, { count: openSongs }] = await Promise.all([
      supabase.from("clip_tags").select("id", { count: "exact", head: true }).eq("run_id", id).eq("status", "proposed"),
      supabase.from("clip_songs").select("id", { count: "exact", head: true }).eq("run_id", id).eq("status", "proposed"),
    ]);
    const remaining = (openTags ?? 0) + (openSongs ?? 0);
    if (remaining === 0) {
      await supabase.from("librarian_runs").update({ status: "reviewed", reviewed_at: now }).eq("id", id);
    }

    return NextResponse.json({
      approved,
      rejected,
      added: addedIds.length,
      songs_approved: songsApproved,
      songs_rejected: songsRejected,
      tags_activated: activate.size,
      still_proposed: remaining,
      run_status: remaining === 0 ? "reviewed" : "open",
    });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

// clip_songs uses confirmed/rejected (its own vocabulary from the catalog).
function songStatus(s: "approved" | "rejected") {
  return s === "approved" ? "confirmed" : "rejected";
}

export const POST = withUsage("/api/librarian/runs/[id]/review", "POST", handlePOST);
