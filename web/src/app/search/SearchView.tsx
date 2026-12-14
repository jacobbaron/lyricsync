"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Cover } from "@/components/Cover";

// The Search tab (mobile redesign, phase 4). One search box over everything
// said, seen, tagged or sung; filter chips by what matched; tags and songs
// that match the words show as shortcuts; each hit opens the clip player at
// the moment that matched. With no words it offers sessions, people and
// songs to browse. The full desktop browser stays at /library.

type Match = { kind: string; snippet: string; timestamp: number | null; score: number };
type Hit = {
  id: string;
  filename: string;
  project_id: string;
  project_name: string;
  duration_secs: number | null;
  recorded_at: string | null;
  created_at: string;
  visual_description: string | null;
  tags: { tag_id: string; status: string; start_s: number | null }[];
  songs: { song_id: string; title: string; status: string }[];
  match: Match | null;
};
type TagNode = { id: string; name: string; kind: string; parent_id: string | null; status: string; aliases: string[] };
type Song = { id: string; title: string; aliases: string[] };
type Facet = { id: string; approved: number; proposed: number };
type Result = {
  clips: Hit[];
  total: number;
  facets: { tags: Facet[]; songs: Facet[] };
  index?: { tags: TagNode[]; songs: Song[] };
};

type Filter = "all" | "said" | "seen" | "tags" | "songs";
const FILTERS: { id: Filter; label: string; kinds: string[] }[] = [
  { id: "all", label: "All", kinds: [] },
  { id: "said", label: "Said", kinds: ["transcript"] },
  { id: "seen", label: "Seen", kinds: ["visual_description", "description", "highlight"] },
  { id: "tags", label: "Tags", kinds: ["tag"] },
  { id: "songs", label: "Songs", kinds: ["song"] },
];
const KIND_LABEL: Record<string, string> = {
  transcript: "Said",
  visual_description: "Seen",
  description: "Seen",
  highlight: "Moment",
  tag: "Tag",
  song: "Song",
  project: "Project",
  filename: "File",
};
// Clips flagged like this are noise in search results.
const HIDDEN_FLAGS = /^(duplicate|test clip)$/i;

function clock(t: number) {
  const m = Math.floor(t / 60);
  return `${m}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
}

function Snippet({ text }: { text: string }) {
  const parts = text.split(/\*\*(.+?)\*\*/g);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 ? (
          <mark key={i} className="rounded-sm bg-accent-soft px-0.5 font-semibold text-inherit">
            {p}
          </mark>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

/** Bold the query words in plain text (descriptions, tag names). */
function markTerms(text: string, terms: string[]): string {
  if (!terms.length || text.includes("**")) return text;
  const re = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return text.replace(re, "**$1**");
}

const SearchIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
);

export function SearchView() {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const q = sp.get("q") ?? "";
  const tagId = sp.get("tag");
  const songId = sp.get("song");
  const filter = (sp.get("f") as Filter) || "all";

  const [text, setText] = useState(q);
  const [data, setData] = useState<Result | null>(null);
  const [index, setIndex] = useState<{ tags: TagNode[]; songs: Song[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reqId = useRef(0);

  // Coming back to a search (Back from a clip) should land exactly where you
  // were: show the last results for this URL straight away from the session
  // cache, put the scroll back, then refresh them quietly.
  const cacheKey = `ls-search:${sp.toString()}`;
  useLayoutEffect(() => {
    try {
      const hit = sessionStorage.getItem(cacheKey);
      if (hit) {
        const cached = JSON.parse(hit) as { data: Result; index: Result["index"]; y: number };
        setData(cached.data);
        if (cached.index) setIndex(cached.index);
        setLoading(false);
        requestAnimationFrame(() => window.scrollTo(0, cached.y || 0));
      }
    } catch {}
    const save = () => {
      // Ignore the scroll-to-top that happens as the next page opens.
      if (window.location.pathname !== "/search") return;
      try {
        const cur = JSON.parse(sessionStorage.getItem(cacheKey) ?? "null");
        if (cur) sessionStorage.setItem(cacheKey, JSON.stringify({ ...cur, y: window.scrollY }));
      } catch {}
    };
    window.addEventListener("scroll", save, { passive: true });
    return () => window.removeEventListener("scroll", save);
  }, [cacheKey]);

  useEffect(() => setText(q), [q]);

  const setParams = (next: Record<string, string | null>) => {
    const u = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(next)) {
      if (v == null || v === "") u.delete(k);
      else u.set(k, v);
    }
    const s = u.toString();
    router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
  };

  // Debounce typing into the URL (which drives the fetch).
  useEffect(() => {
    if (text === q) return;
    const h = setTimeout(() => setParams({ q: text.trim() || null, f: null, tag: null, song: null }), 300);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  useEffect(() => {
    const id = ++reqId.current;
    const u = new URLSearchParams();
    if (q) u.set("q", q);
    if (tagId) u.set("tag", tagId);
    if (songId) u.set("song", songId);
    if (!index) u.set("include", "index");
    setLoading(true);
    setError(null);
    fetch(`/api/library/clips?${u}`)
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
        return body as Result;
      })
      .then((d) => {
        if (id !== reqId.current) return;
        if (d.index) setIndex(d.index);
        setData(d);
        try {
          const prev = JSON.parse(sessionStorage.getItem(cacheKey) ?? "null");
          sessionStorage.setItem(
            cacheKey,
            JSON.stringify({ data: { ...d, index: undefined }, index: d.index ?? index, y: prev?.y ?? window.scrollY }),
          );
        } catch {
          // Storage full: skip caching; the page still works.
        }
      })
      .catch((e) => id === reqId.current && setError((e as Error).message))
      .finally(() => id === reqId.current && setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, tagId, songId]);

  const tags = useMemo(() => index?.tags ?? [], [index]);
  const tagById = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);
  const pathOf = (t: TagNode) => {
    const out: string[] = [];
    for (let cur: TagNode | undefined = t; cur && out.length < 8; cur = cur.parent_id ? tagById.get(cur.parent_id) : undefined)
      out.unshift(cur.name);
    return out;
  };
  const hiddenFlagIds = useMemo(
    () => new Set(tags.filter((t) => t.kind === "flag" && HIDDEN_FLAGS.test(t.name)).map((t) => t.id)),
    [tags],
  );
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of data?.facets.tags ?? []) m.set(f.id, f.approved);
    for (const f of data?.facets.songs ?? []) m.set(f.id, f.approved);
    return m;
  }, [data]);

  const terms = q.toLowerCase().split(/\s+/).filter((t) => t.length > 1);
  const clips = (data?.clips ?? []).filter((c) => !c.tags.some((t) => hiddenFlagIds.has(t.tag_id)));
  const kinds = FILTERS.find((f) => f.id === filter)?.kinds ?? [];
  const shown = q && kinds.length ? clips.filter((c) => c.match && kinds.includes(c.match.kind)) : clips;
  const kindCount = (f: (typeof FILTERS)[number]) =>
    f.kinds.length ? clips.filter((c) => c.match && f.kinds.includes(c.match.kind)).length : clips.length;

  // Tags / songs whose name matches every query word: offered as shortcuts.
  const nameHit = (name: string, aliases: string[] = []) =>
    terms.length > 0 && [name, ...aliases].some((n) => terms.every((t) => n.toLowerCase().includes(t)));
  const tagShortcuts = q
    ? tags
        .filter((t) => t.status !== "archived" && t.status !== "rejected" && t.kind !== "flag" && nameHit(t.name, t.aliases))
        .sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0))
        .slice(0, 3)
    : [];
  const songShortcuts = q ? (index?.songs ?? []).filter((s) => nameHit(s.title, s.aliases)).slice(0, 2) : [];

  const scoped = tagId ? tagById.get(tagId) : null;
  const scopedSong = songId ? index?.songs.find((s) => s.id === songId) : null;
  const browsing = !q && !tagId && !songId;

  const back = `/search${sp.toString() ? `?${sp}` : ""}`;
  const clipHref = (c: Hit) => {
    const t = c.match?.timestamp;
    const u = new URLSearchParams({ from: back });
    if (t != null && t > 0) u.set("t", String(Math.max(0, Math.floor(t - 1))));
    return `/projects/${c.project_id}/clips/${c.id}?${u}`;
  };

  // Browse view: sessions, people, songs.
  const byKind = (k: string) =>
    tags.filter((t) => t.kind === k && t.status !== "archived" && t.status !== "rejected" && !tags.some((c) => c.parent_id === t.id));
  const browseGroups = [
    { title: "Sessions", items: byKind("session").map((t) => ({ key: t.id, label: t.name, href: `/search?tag=${t.id}` })) },
    { title: "People", items: byKind("person").map((t) => ({ key: t.id, label: t.name, href: `/search?tag=${t.id}` })) },
    { title: "Songs", items: (index?.songs ?? []).map((s) => ({ key: s.id, label: `♪ ${s.title}`, href: `/search?song=${s.id}` })) },
    { title: "Places", items: byKind("place").map((t) => ({ key: t.id, label: t.name, href: `/search?tag=${t.id}` })) },
  ].filter((g) => g.items.length);

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-4 pt-[max(24px,env(safe-area-inset-top))] pb-10">
      <h1 className="font-serif text-[40px] leading-none">Search</h1>

      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setParams({ q: text.trim() || null, f: null, tag: null, song: null });
          (document.activeElement as HTMLElement | null)?.blur();
        }}
        className="flex h-12 items-center gap-2.5 rounded-full bg-mist px-4 text-muted focus-within:ring-2 focus-within:ring-ink"
      >
        <SearchIcon />
        <input
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Words, people, songs, places…"
          aria-label="Search the library"
          enterKeyHint="search"
          className="min-w-0 flex-1 bg-transparent text-base text-ink outline-none placeholder:text-muted"
        />
      </form>

      {q && (
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none]" role="tablist" aria-label="What matched">
          {FILTERS.map((f) => {
            const n = kindCount(f);
            const on = filter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                role="tab"
                aria-selected={on}
                disabled={!on && n === 0 && f.id !== "all"}
                onClick={() => setParams({ f: f.id === "all" ? null : f.id })}
                className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-4 text-[14px] font-semibold transition-colors disabled:opacity-40 ${
                  on ? "bg-ink text-white" : "border border-line bg-white text-ink"
                }`}
              >
                {f.label}
                {data && <span className={on ? "text-white/60" : "text-muted"}>{n}</span>}
              </button>
            );
          })}
        </div>
      )}

      {(scoped || scopedSong) && (
        <div className="flex items-center gap-3 rounded-2xl bg-mist p-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-white text-lg">{scopedSong ? "♪" : "#"}</span>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[15px] font-semibold">{scopedSong?.title ?? scoped?.name}</span>
            <span className="truncate text-xs text-muted">
              {scoped ? pathOf(scoped).slice(0, -1).join(" › ") || KIND_LABEL[scoped.kind] || scoped.kind : "Song"}
              {data ? ` · ${clips.length} clip${clips.length === 1 ? "" : "s"}` : ""}
            </span>
          </div>
          <button type="button" onClick={() => setParams({ tag: null, song: null })} className="text-[13px] font-semibold underline-offset-4 hover:underline">
            Clear
          </button>
        </div>
      )}

      {(tagShortcuts.length > 0 || songShortcuts.length > 0) && filter === "all" && (
        <div className="flex flex-col gap-2">
          {songShortcuts.map((s) => (
            <button key={s.id} type="button" onClick={() => setParams({ song: s.id, q: null, f: null })} className="flex items-center gap-3 rounded-2xl bg-mist p-3 text-left transition-transform active:scale-[0.99]">
              <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-accent-soft text-lg">♪</span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[15px] font-semibold">{s.title}</span>
                <span className="text-xs text-muted">Song</span>
              </span>
              <span className="text-[13px] text-muted">{counts.get(s.id) ?? 0} clips</span>
            </button>
          ))}
          {tagShortcuts.map((t) => (
            <button key={t.id} type="button" onClick={() => setParams({ tag: t.id, q: null, f: null })} className="flex items-center gap-3 rounded-2xl bg-mist p-3 text-left transition-transform active:scale-[0.99]">
              <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-white text-lg">#</span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[15px] font-semibold">{t.name}</span>
                <span className="truncate text-xs text-muted">{pathOf(t).slice(0, -1).join(" › ") || KIND_LABEL[t.kind] || t.kind}</span>
              </span>
              <span className="text-[13px] text-muted">{counts.get(t.id) ?? 0} clips</span>
            </button>
          ))}
        </div>
      )}

      {error && <p className="text-sm text-red-600">{error}</p>}

      {browsing && index && browseGroups.length > 0 && (
        <div className="flex flex-col gap-5 pt-1">
          {browseGroups.map((g) => (
            <section key={g.title} className="flex flex-col gap-2">
              <h2 className="text-xs font-semibold tracking-[0.6px] text-muted uppercase">{g.title}</h2>
              <div className="flex flex-wrap gap-2">
                {g.items.map((it) => (
                  <Link key={it.key} href={it.href} className="inline-flex h-9 items-center rounded-full border border-line bg-white px-4 text-[14px] font-medium transition-transform active:scale-95">
                    {it.label}
                  </Link>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {!browsing || data || loading ? (
        <section className="flex flex-col gap-3">
          {(q || tagId || songId || clips.length > 0) && (
            <h2 className="pt-1 text-xs font-semibold tracking-[0.6px] text-muted uppercase">
              {browsing ? "Newest clips" : q ? (loading ? "Searching…" : `${shown.length} clip${shown.length === 1 ? "" : "s"}`) : "Clips"}
            </h2>
          )}
          {loading && !data && (
            <ul className="flex flex-col gap-3.5" aria-hidden="true">
              {[0, 1, 2, 3].map((k) => (
                <li key={k} className="flex gap-3">
                  <span className="skeleton h-24 w-[72px] shrink-0 rounded-xl" />
                  <span className="flex flex-1 flex-col gap-2 pt-1">
                    <span className="skeleton h-3 w-1/2 rounded" />
                    <span className="skeleton h-3.5 w-full rounded" />
                    <span className="skeleton h-3.5 w-4/5 rounded" />
                  </span>
                </li>
              ))}
            </ul>
          )}
          <ul className="flex flex-col gap-3.5">
            {(browsing ? shown.slice(0, 12) : shown).map((c, i) => {
              const m = c.match;
              const textMatch = m && (m.kind === "transcript" || m.kind === "highlight" || m.kind === "visual_description");
              const line = textMatch ? m!.snippet : c.visual_description ? markTerms(c.visual_description, terms) : null;
              const ts = m?.timestamp;
              return (
                <li key={c.id} className="animate-rise" style={{ ["--i" as string]: i }}>
                  <Link href={clipHref(c)} className="flex items-start gap-3 rounded-2xl transition-transform active:scale-[0.99]">
                    <span className="relative shrink-0">
                      <Cover clipId={c.id} className="block h-24 w-[72px] rounded-xl" />
                      {(ts != null || c.duration_secs) && (
                        <span className="absolute bottom-1.5 left-1.5 rounded-md bg-black/55 px-1.5 py-0.5 text-[11px] font-semibold text-white tabular-nums">
                          {ts != null ? clock(ts) : clock(c.duration_secs!)}
                        </span>
                      )}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-1 pt-0.5">
                      <span className="truncate text-xs font-semibold text-muted">
                        {[m ? KIND_LABEL[m.kind] ?? m.kind : null, c.filename.replace(/\.[^.]+$/, ""), c.project_name].filter(Boolean).join(" · ")}
                      </span>
                      {line && (
                        <span className={`text-[14px] leading-snug ${m?.kind === "transcript" ? "" : "text-zinc-700"} line-clamp-3`}>
                          {m?.kind === "transcript" ? "“" : ""}
                          <Snippet text={line} />
                          {m?.kind === "transcript" ? "”" : ""}
                        </span>
                      )}
                      {c.songs.length > 0 && (
                        <span className="truncate text-xs text-muted">♪ {c.songs.map((s) => s.title).join(", ")}</span>
                      )}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {!loading && !error && shown.length === 0 && !browsing && (
            <div className="flex flex-col items-center gap-1 rounded-3xl bg-mist px-6 py-10 text-center">
              <span className="font-serif text-2xl">Nothing yet</span>
              <span className="text-sm text-muted">
                {q ? `No clip says, shows or is tagged “${q}”. Try fewer words.` : "No clips here yet."}
              </span>
            </div>
          )}
        </section>
      ) : null}

      <Link href="/library" className="self-center pt-2 text-[13px] text-muted underline-offset-4 hover:underline">
        Open the full library browser ›
      </Link>
    </div>
  );
}
