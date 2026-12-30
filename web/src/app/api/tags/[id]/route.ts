import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth/resolve";
import { TAG_COLUMNS, TAG_KINDS, loadTags, pathOf, type TagRow } from "@/lib/librarian/tags";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// ── GET /api/tags/{id} ──────────────────────────────────────────────────────
// One tag with its path and the clips on it (approved + proposed).
async function handleGET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { supabase } = auth;
  const { data: tag } = await supabase.from("tags").select(TAG_COLUMNS).eq("id", id).maybeSingle();
  if (!tag) return NextResponse.json({ error: "Tag not found" }, { status: 404 });
  const tags = await loadTags(supabase, tag.library_id);
  const byId = new Map(tags.map((t) => [t.id, t]));
  const { data: uses } = await supabase
    .from("clip_tags")
    .select("id, clip_id, start_s, end_s, note, status, source, confidence, evidence, clips(filename, projects(name))")
    .eq("tag_id", id)
    .neq("status", "rejected")
    .limit(1000);
  return NextResponse.json({
    tag: { ...tag, path: pathOf(tag as TagRow, byId) },
    children: tags.filter((t) => t.parent_id === id).map((t) => ({ id: t.id, name: t.name, status: t.status })),
    clips: (uses ?? []).map((u) => {
      const c = (Array.isArray(u.clips) ? u.clips[0] : u.clips) as { filename: string; projects: { name: string } | { name: string }[] | null } | null;
      const p = c?.projects ? (Array.isArray(c.projects) ? c.projects[0] : c.projects) : null;
      const { clips: _c, ...rest } = u;
      void _c;
      return { ...rest, filename: c?.filename ?? null, project: p?.name ?? null };
    }),
  });
}

// ── PATCH /api/tags/{id} ────────────────────────────────────────────────────
// Rename, move (parent_id; null = root), redefine, set aliases, change kind,
// or change status: 'active' (approve a proposed tag), 'archived' (retire),
// 'proposed'. Renaming keeps the old name as an alias. Merging has its own
// route. Clips on the tag are untouched by any of this.
const Body = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  parent_id: z.string().uuid().nullable().optional(),
  kind: z.enum(TAG_KINDS).optional(),
  definition: z.string().max(1000).nullable().optional(),
  aliases: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
  status: z.enum(["proposed", "active", "archived"]).optional(),
});

async function handlePATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body", issues: parsed.error.issues }, { status: 400 });
  }
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { supabase } = auth;
  const b = parsed.data;

  const { data: tag } = await supabase.from("tags").select(TAG_COLUMNS).eq("id", id).maybeSingle();
  if (!tag) return NextResponse.json({ error: "Tag not found" }, { status: 404 });
  if (tag.status === "merged") return NextResponse.json({ error: "Tag was merged; edit the tag it was merged into" }, { status: 409 });

  const patch: Record<string, unknown> = {};
  let aliases: string[] = b.aliases ?? tag.aliases ?? [];
  if (b.name && b.name !== tag.name) {
    patch.name = b.name;
    aliases = [...new Set([...aliases, tag.name])].filter((a) => a.toLowerCase() !== b.name!.toLowerCase());
  }
  if (b.aliases || patch.name) patch.aliases = aliases;
  if (b.kind) patch.kind = b.kind;
  if (b.definition !== undefined) patch.definition = b.definition;
  if (b.status) patch.status = b.status;
  if (b.parent_id !== undefined) {
    if (b.parent_id === id) return NextResponse.json({ error: "A tag can't be its own parent" }, { status: 400 });
    if (b.parent_id) {
      const tags = await loadTags(supabase, tag.library_id);
      const byId = new Map(tags.map((t) => [t.id, t]));
      const parent = byId.get(b.parent_id);
      if (!parent) return NextResponse.json({ error: "Parent not found in this library" }, { status: 400 });
      for (let cur: TagRow | undefined = parent; cur; cur = cur.parent_id ? byId.get(cur.parent_id) : undefined) {
        if (cur.id === id) return NextResponse.json({ error: "That would make a loop" }, { status: 400 });
      }
    }
    patch.parent_id = b.parent_id;
  }
  if (!Object.keys(patch).length) return NextResponse.json({ tag });

  const { data, error } = await supabase.from("tags").update(patch).eq("id", id).select(TAG_COLUMNS).single();
  if (error) {
    const status = error.code === "23505" ? 409 : 500;
    return NextResponse.json({ error: status === 409 ? "A tag with that name already exists there" : error.message }, { status });
  }
  return NextResponse.json({ tag: data });
}

export const GET = withUsage("/api/tags/[id]", "GET", handleGET);
export const PATCH = withUsage("/api/tags/[id]", "PATCH", handlePATCH);
