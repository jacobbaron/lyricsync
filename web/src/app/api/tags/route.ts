import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth/resolve";
import { loadLibrary } from "@/lib/librarian/context";
import { TAG_COLUMNS, TAG_KINDS, buildTree, loadTags, resolveTagPath } from "@/lib/librarian/tags";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── GET /api/tags ───────────────────────────────────────────────────────────
// The library's tag taxonomy as a tree. Each node: {id, library_id, parent_id,
// name, kind, definition, aliases, status, merged_into, path, approved_count,
// proposed_count, children[]}. Counts are clip_tags on that exact tag.
//   ?library_id=…  (default: caller's oldest library)
async function handleGET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { supabase } = auth;
  const url = new URL(request.url);
  try {
    const library = await loadLibrary(supabase, url.searchParams.get("library_id"));
    if (!library) return NextResponse.json({ error: "No library" }, { status: 404 });
    const tags = await loadTags(supabase, library.id);
    const counts = new Map<string, { approved: number; proposed: number }>();
    if (tags.length) {
      const { data, error } = await supabase
        .from("clip_tags")
        .select("tag_id, status")
        .in("tag_id", tags.map((t) => t.id))
        .neq("status", "rejected")
        .limit(10000);
      if (error) throw new Error(error.message);
      for (const r of data ?? []) {
        const c = counts.get(r.tag_id) ?? { approved: 0, proposed: 0 };
        if (r.status === "approved") c.approved++;
        else c.proposed++;
        counts.set(r.tag_id, c);
      }
    }
    return NextResponse.json({ library_id: library.id, tags: buildTree(tags, counts) });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

// ── POST /api/tags ──────────────────────────────────────────────────────────
// Create a tag by path ("Studio build / Acoustic panels / Hanging"). Missing
// parents are created too, 'active' unless propose: true (e.g. the agent
// suggesting a taxonomy branch it wants a person to settle).
const CreateBody = z.object({
  path: z.string().trim().min(1).max(300),
  kind: z.enum(TAG_KINDS).optional(),
  definition: z.string().max(1000).optional(),
  aliases: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
  library_id: z.string().uuid().optional(),
  as_agent: z.boolean().optional(),
  propose: z.boolean().optional(),
});

async function handlePOST(request: Request) {
  const parsed = CreateBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body", issues: parsed.error.issues }, { status: 400 });
  }
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { supabase, ownerEmail } = auth;
  const b = parsed.data;
  try {
    const library = await loadLibrary(supabase, b.library_id);
    if (!library) return NextResponse.json({ error: "No library" }, { status: 404 });
    const tags = await loadTags(supabase, library.id);
    const { tag, created } = await resolveTagPath(supabase, library.id, tags, b.path, {
      kind: b.kind,
      definition: b.definition,
      createdBy: b.as_agent ? "librarian" : ownerEmail,
      status: b.propose ? "proposed" : "active",
    });
    const patch: Record<string, unknown> = {};
    if (!b.propose) {
      // A person creating a path makes every segment of it real.
      const byId = new Map(tags.map((t) => [t.id, t]));
      const chain: string[] = [];
      for (let cur = byId.get(tag.id); cur; cur = cur.parent_id ? byId.get(cur.parent_id) : undefined) {
        if (cur.status === "proposed") chain.push(cur.id);
      }
      if (chain.length) await supabase.from("tags").update({ status: "active" }).in("id", chain);
    }
    if (b.aliases?.length) patch.aliases = [...new Set([...(tag.aliases ?? []), ...b.aliases])];
    if (b.definition && !created) patch.definition = b.definition;
    if (Object.keys(patch).length) await supabase.from("tags").update(patch).eq("id", tag.id);
    const { data } = await supabase.from("tags").select(TAG_COLUMNS).eq("id", tag.id).single();
    return NextResponse.json({ tag: data, created }, { status: created ? 201 : 200 });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

export const GET = withUsage("/api/tags", "GET", handleGET);
export const POST = withUsage("/api/tags", "POST", handlePOST);
