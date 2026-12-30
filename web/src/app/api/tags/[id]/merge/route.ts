import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth/resolve";
import { TAG_COLUMNS, loadTags, type TagRow } from "@/lib/librarian/tags";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── POST /api/tags/{id}/merge {into} ────────────────────────────────────────
// Merge tag {id} into {into}: its clip tags and child tags move to {into}, its
// name and aliases become aliases of {into}, and it is left as status
// 'merged' (merged_into = {into}) so old references still resolve.
// Where a clip already has {into} as a whole-clip tag, the duplicate is
// dropped, keeping the stronger status (approved > proposed > rejected).
const Body = z.object({ into: z.string().uuid() });
const RANK: Record<string, number> = { approved: 2, proposed: 1, rejected: 0 };

async function handlePOST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Body must be {into: <tag id>}" }, { status: 400 });
  const into = parsed.data.into;
  if (into === id) return NextResponse.json({ error: "Can't merge a tag into itself" }, { status: 400 });
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { supabase } = auth;

  try {
    const { data: src } = await supabase.from("tags").select(TAG_COLUMNS).eq("id", id).maybeSingle();
    const { data: dst } = await supabase.from("tags").select(TAG_COLUMNS).eq("id", into).maybeSingle();
    if (!src || !dst) return NextResponse.json({ error: "Tag not found" }, { status: 404 });
    if (src.library_id !== dst.library_id) return NextResponse.json({ error: "Tags are in different libraries" }, { status: 400 });
    if (dst.status === "merged") return NextResponse.json({ error: "Target was itself merged" }, { status: 409 });
    const tags = await loadTags(supabase, src.library_id);
    const byId = new Map(tags.map((t) => [t.id, t]));
    for (let cur: TagRow | undefined = byId.get(into); cur; cur = cur.parent_id ? byId.get(cur.parent_id) : undefined) {
      if (cur.id === id) return NextResponse.json({ error: "Can't merge a tag into its own child" }, { status: 400 });
    }

    // 1. Clip tags.
    const [{ data: srcUses }, { data: dstUses }] = await Promise.all([
      supabase.from("clip_tags").select("id, clip_id, start_s, status").eq("tag_id", id),
      supabase.from("clip_tags").select("id, clip_id, start_s, status").eq("tag_id", into).is("start_s", null),
    ]);
    const dstWhole = new Map((dstUses ?? []).map((u) => [u.clip_id, u]));
    let moved = 0;
    let deduped = 0;
    for (const u of srcUses ?? []) {
      const clash = u.start_s == null ? dstWhole.get(u.clip_id) : undefined;
      if (clash) {
        if ((RANK[u.status] ?? 0) > (RANK[clash.status] ?? 0)) {
          await supabase.from("clip_tags").update({ status: u.status }).eq("id", clash.id);
        }
        await supabase.from("clip_tags").delete().eq("id", u.id);
        deduped++;
      } else {
        const { error } = await supabase.from("clip_tags").update({ tag_id: into }).eq("id", u.id);
        if (error) throw new Error(error.message);
        moved++;
      }
    }

    // 2. Children move under the target (a same-named child is merged too).
    const children = tags.filter((t) => t.parent_id === id);
    let childConflicts = 0;
    for (const c of children) {
      const { error } = await supabase.from("tags").update({ parent_id: into }).eq("id", c.id);
      if (error) childConflicts++;
    }

    // 3. Names → aliases; mark merged.
    const aliases = [...new Set([...(dst.aliases ?? []), src.name, ...(src.aliases ?? [])])].filter(
      (a) => a.toLowerCase() !== dst.name.toLowerCase(),
    );
    await supabase.from("tags").update({ aliases, ...(dst.status === "proposed" && src.status === "active" ? { status: "active" } : {}) }).eq("id", into);
    const { error: mErr } = await supabase.from("tags").update({ status: "merged", merged_into: into }).eq("id", id);
    if (mErr) throw new Error(mErr.message);

    return NextResponse.json({ merged: id, into, clip_tags_moved: moved, duplicates_dropped: deduped, children_moved: children.length - childConflicts, child_name_conflicts: childConflicts });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

export const POST = withUsage("/api/tags/[id]/merge", "POST", handlePOST);
