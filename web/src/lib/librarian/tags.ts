import type { SupabaseClient } from "@supabase/supabase-js";

// Tag taxonomy helpers shared by the librarian routes and /api/tags.
//
// A tag is addressed by its path, e.g. "Studio build/Acoustic panels/Hanging".
// Path segments are matched case-insensitively (and against aliases), so the
// agent can write the name it sees in the taxonomy without needing ids.

export const TAG_KINDS = [
  "topic",
  "activity",
  "video_type",
  "person",
  "pet",
  "place",
  "brand",
  "flag",
  "custom",
  "session",
] as const;
export type TagKind = (typeof TAG_KINDS)[number];

export interface TagRow {
  id: string;
  library_id: string;
  parent_id: string | null;
  name: string;
  kind: TagKind;
  definition: string | null;
  aliases: string[];
  status: "proposed" | "active" | "merged" | "archived";
  merged_into: string | null;
}

export interface TagNode extends TagRow {
  path: string;
  approved_count: number;
  proposed_count: number;
  children: TagNode[];
}

export const TAG_COLUMNS =
  "id, library_id, parent_id, name, kind, definition, aliases, status, merged_into";

export function splitPath(path: string): string[] {
  return path
    .split(/\s*(?:\/|›|>)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const norm = (s: string) => s.trim().toLowerCase();

// Kinds that describe a whole branch (People / Sydney, Places / Deck) pass
// down to children; a brand's children are what the brand does (activities).
function inherit(parent: TagRow | null): TagKind {
  if (!parent) return "topic";
  if (parent.kind === "brand") return "activity";
  return parent.kind;
}
// A new root takes the leaf's kind only when that kind names the branch.
function rootKind(kind: TagKind | undefined): TagKind {
  return kind && ["person", "pet", "place", "brand", "flag", "session"].includes(kind) ? kind : "topic";
}

export async function loadTags(supabase: SupabaseClient, libraryId: string): Promise<TagRow[]> {
  const { data, error } = await supabase
    .from("tags")
    .select(TAG_COLUMNS)
    .eq("library_id", libraryId)
    .order("name");
  if (error) throw new Error(error.message);
  return (data ?? []) as TagRow[];
}

export function pathOf(tag: TagRow, byId: Map<string, TagRow>): string {
  const parts: string[] = [];
  let cur: TagRow | undefined = tag;
  let guard = 0;
  while (cur && guard++ < 20) {
    parts.unshift(cur.name);
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return parts.join(" / ");
}

// Find a child of `parentId` named `name` (or aliased to it). Merged tags
// resolve to the tag they were merged into.
function findChild(
  tags: TagRow[],
  byId: Map<string, TagRow>,
  parentId: string | null,
  name: string,
): TagRow | undefined {
  const n = norm(name);
  const hit = tags.find(
    (t) =>
      t.parent_id === parentId &&
      t.status !== "archived" &&
      (norm(t.name) === n || (t.aliases ?? []).some((a) => norm(a) === n)),
  );
  if (hit?.status === "merged" && hit.merged_into) return byId.get(hit.merged_into) ?? hit;
  return hit;
}

// Resolve a tag path to a tag id, creating any missing segments as
// `status` (default 'proposed'). `kind` applies to created segments (parents inherit it
// unless they already exist). Mutates `tags` so later calls in the same
// request see the new rows.
export async function resolveTagPath(
  supabase: SupabaseClient,
  libraryId: string,
  tags: TagRow[],
  path: string,
  opts: { kind?: TagKind; definition?: string | null; createdBy: string; status?: "proposed" | "active" },
): Promise<{ tag: TagRow; created: boolean }> {
  const parts = splitPath(path);
  if (!parts.length) throw new Error(`empty tag path: ${JSON.stringify(path)}`);
  const byId = new Map(tags.map((t) => [t.id, t]));
  let parent: TagRow | null = null;
  let created = false;
  for (let i = 0; i < parts.length; i++) {
    const existing = findChild(tags, byId, parent?.id ?? null, parts[i]);
    if (existing) {
      parent = existing;
      continue;
    }
    const isLeaf = i === parts.length - 1;
    const { data, error } = await supabase
      .from("tags")
      .insert({
        library_id: libraryId,
        parent_id: parent?.id ?? null,
        name: parts[i],
        // The given kind is the leaf's; new parents follow their own parent.
        kind: isLeaf ? (opts.kind ?? inherit(parent)) : parent ? inherit(parent) : rootKind(opts.kind),
        definition: isLeaf ? (opts.definition ?? null) : null,
        status: opts.status ?? "proposed",
        created_by: opts.createdBy,
      })
      .select(TAG_COLUMNS)
      .single();
    if (error) throw new Error(`creating tag "${parts.slice(0, i + 1).join(" / ")}": ${error.message}`);
    const row = data as TagRow;
    tags.push(row);
    byId.set(row.id, row);
    parent = row;
    created = true;
  }
  return { tag: parent as TagRow, created };
}

export function buildTree(
  tags: TagRow[],
  counts: Map<string, { approved: number; proposed: number }>,
): TagNode[] {
  const byId = new Map(tags.map((t) => [t.id, t]));
  const nodes = new Map<string, TagNode>();
  for (const t of tags) {
    const c = counts.get(t.id) ?? { approved: 0, proposed: 0 };
    nodes.set(t.id, {
      ...t,
      path: pathOf(t, byId),
      approved_count: c.approved,
      proposed_count: c.proposed,
      children: [],
    });
  }
  const roots: TagNode[] = [];
  for (const n of nodes.values()) {
    const parent = n.parent_id ? nodes.get(n.parent_id) : undefined;
    if (parent) parent.children.push(n);
    else roots.push(n);
  }
  const sort = (xs: TagNode[]) => {
    xs.sort((a, b) => a.name.localeCompare(b.name));
    xs.forEach((x) => sort(x.children));
  };
  sort(roots);
  return roots;
}
