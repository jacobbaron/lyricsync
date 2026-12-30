// Pure helpers that decide what a usage row records. No imports, so they can
// be unit-tested with plain `node --test` (see scripts/usage.test.ts).
//
// Privacy rule: record the *shape* of a call (which fields and edit ops were
// used), never the content. Request bodies, lyrics, transcripts, search text
// and overlay copy are never stored. Only the short enum-like fields listed in
// VALUE_KEYS keep their value.

// Fields whose value is a short label worth counting (e.g. which analysis
// variant or caption style gets used). Everything else is recorded by name only.
export const VALUE_KEYS = new Set([
  "variant",
  "style",
  "kind",
  "role",
  "mode",
  "engine",
  "font",
  "position",
  "retention",
  "type",
  "easing",
]);

const MAX_KEYS = 40;
const MAX_VALUE_LEN = 40;

export interface UsageOptions {
  query_keys?: string[];
  body_keys?: string[];
  ops?: string[];
  values?: Record<string, string>;
  body_type?: string;
}

function shortLabel(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") return null;
  const s = String(v);
  if (s.length === 0 || s.length > MAX_VALUE_LEN) return null;
  // A label, not prose: no whitespace runs that look like a sentence.
  if (/\s/.test(s.trim()) && s.trim().split(/\s+/).length > 3) return null;
  return s;
}

// Collect allow-listed label values from an object and (one level of) the
// objects inside its arrays, e.g. ops[].type for set_transition.
function collectValues(
  obj: Record<string, unknown>,
  prefix: string,
  into: Record<string, string>,
): void {
  for (const [k, v] of Object.entries(obj)) {
    if (VALUE_KEYS.has(k)) {
      const label = shortLabel(v);
      if (label !== null) {
        const key = prefix + k;
        // Several ops may set the same key; keep distinct values, comma-joined.
        const prev = into[key];
        if (!prev) into[key] = label;
        else if (!prev.split(",").includes(label) && prev.length < 200) into[key] = `${prev},${label}`;
      }
    } else if (v && typeof v === "object" && !Array.isArray(v) && prefix === "") {
      collectValues(v as Record<string, unknown>, `${k}.`, into);
    }
  }
}

export function extractOptions(url: URL, body: unknown): UsageOptions {
  const out: UsageOptions = {};
  const values: Record<string, string> = {};

  const qk = [...new Set([...url.searchParams.keys()])].slice(0, MAX_KEYS);
  if (qk.length) out.query_keys = qk;
  for (const k of qk) {
    if (VALUE_KEYS.has(k)) {
      const label = shortLabel(url.searchParams.get(k));
      if (label !== null) values[`query.${k}`] = label;
    }
  }

  if (Array.isArray(body)) {
    out.body_type = "array";
  } else if (body && typeof body === "object") {
    const obj = body as Record<string, unknown>;
    out.body_keys = Object.keys(obj).slice(0, MAX_KEYS);
    collectValues(obj, "", values);

    // Edit-op vocabulary: which ops were sent, in order (ops[].op).
    if (Array.isArray(obj.ops)) {
      const ops: string[] = [];
      for (const op of obj.ops.slice(0, 200)) {
        if (op && typeof op === "object") {
          const name = (op as Record<string, unknown>).op;
          if (typeof name === "string" && name.length <= MAX_VALUE_LEN) ops.push(name);
          collectValues(op as Record<string, unknown>, "ops.", values);
        }
      }
      if (ops.length) out.ops = ops;
    }
  }

  if (Object.keys(values).length) out.values = values;
  return out;
}

// "/api/stories/[id]/edit" + {id} → {story: id}. The id is named after the
// path segment in front of it, so rows can be joined to projects/clips/stories.
const SEGMENT_NAMES: Record<string, string> = {
  stories: "story",
  clips: "clip",
  projects: "project",
  songs: "song",
  tags: "tag",
  "clip-tags": "clip_tag",
  runs: "librarian_run",
  keys: "api_key",
};

export function idsFromRoute(
  route: string,
  params: Record<string, string | string[] | undefined> | undefined,
): Record<string, string> | undefined {
  if (!params) return undefined;
  const parts = route.split("/").filter(Boolean);
  const ids: Record<string, string> = {};
  parts.forEach((part, i) => {
    const m = /^\[(\.\.\.)?(\w+)\]$/.exec(part);
    if (!m) return;
    const raw = params[m[2]];
    const value = Array.isArray(raw) ? raw.join("/") : raw;
    if (!value) return;
    let prev = parts[i - 1] ?? m[2];
    if (prev === "songs" && parts[i - 2] === "catalog") prev = "catalog_songs";
    const name = prev === "catalog_songs" ? "catalog_song" : (SEGMENT_NAMES[prev] ?? m[2]);
    ids[name] = value.slice(0, 100);
  });
  return Object.keys(ids).length ? ids : undefined;
}

// Coarse client family from the User-Agent; the full string is not stored.
export function userAgentFamily(ua: string | null): string | null {
  if (!ua) return null;
  if (/^Mozilla\//.test(ua)) {
    if (/iPhone|iPad|Android|Mobile/.test(ua)) return "browser-mobile";
    return "browser";
  }
  const first = ua.split(/[\s/]/)[0]?.toLowerCase() ?? "";
  if (!first) return null;
  return first.slice(0, 30);
}

// Caller-supplied tags (X-LyricSync-Client / X-LyricSync-Session): keep them
// short and printable so a bad header can't bloat the table.
export function cleanTag(v: string | null, max: number): string | null {
  if (!v) return null;
  const s = v.replace(/[^\w.:@/+-]/g, "").slice(0, max);
  return s || null;
}
