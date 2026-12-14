"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  BrowseResult,
  FacetCount,
  LibraryClip,
  TagKind,
  TagNode,
  TextMatch,
} from "@/lib/library/browse";
import { ShareClips } from "./ShareClips";
import type { ClipRef } from "./useClipShare";

type Row = LibraryClip & { match: TextMatch | null };
interface IndexInfo {
  tags: TagNode[];
  songs: { id: string; title: string; aliases: string[] }[];
  projects: { id: string; name: string }[];
}
interface ApiResponse extends BrowseResult {
  tags_available: boolean;
  warnings?: string[];
  index?: IndexInfo;
}

// Sidebar section order. Songs and projects are slotted in by key.
const SECTIONS: { key: string; label: string; kinds?: TagKind[] }[] = [
  { key: "session", label: "Sessions", kinds: ["session"] },
  { key: "people", label: "People & pets", kinds: ["person", "pet"] },
  { key: "songs", label: "Songs" },
  { key: "brand", label: "Brands", kinds: ["brand"] },
  { key: "video_type", label: "Video type", kinds: ["video_type"] },
  { key: "activity", label: "Activity", kinds: ["activity"] },
  { key: "topic", label: "Topics", kinds: ["topic", "custom"] },
  { key: "place", label: "Places", kinds: ["place"] },
  { key: "flag", label: "Flags", kinds: ["flag"] },
  { key: "projects", label: "Projects" },
];

const KIND_CHIP: Record<string, string> = {
  person: "bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200",
  pet: "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-200",
  brand: "bg-pink-100 text-pink-800 dark:bg-pink-900/40 dark:text-pink-200",
  video_type: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  activity: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
  place: "bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-200",
  flag: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
  song: "bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200",
  session: "bg-accent-soft text-ink",
  project: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200",
  default: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200",
};

const SORTS = [
  ["relevance", "Best match"],
  ["newest", "Newest"],
  ["oldest", "Oldest"],
  ["longest", "Longest"],
  ["shortest", "Shortest"],
  ["name", "Name"],
] as const;

function fmtDur(s: number | null): string {
  if (s == null) return "";
  const m = Math.floor(s / 60);
  const sec = Math.round(s % 60);
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** "**word**" markers from ts_headline → <mark>. */
function Snippet({ text }: { text: string }) {
  const parts = text.split(/\*\*(.+?)\*\*/g);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 ? (
          <mark key={i} className="bg-yellow-200/70 dark:bg-yellow-500/30 text-inherit rounded px-0.5">
            {p}
          </mark>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

/**
 * The search match is shown under the description only when it adds
 * something: what was said, or a timed moment. A whole-clip tag, song,
 * project or filename match is already visible as a chip or the card title,
 * and a description match is the description itself.
 */
function showsMatch(m: { kind: string; timestamp: number | null } | null): m is { kind: string; snippet: string; timestamp: number | null; score: number } {
  if (!m) return false;
  if (m.kind === "transcript" || m.kind === "highlight") return true;
  return m.kind === "tag" && m.timestamp != null;
}

const MATCH_LABEL: Record<string, string> = {
  transcript: "said",
  visual_description: "seen",
  description: "seen",
  highlight: "moment",
  tag: "tag",
  song: "song",
  project: "project",
  filename: "file",
};

export function LibraryBrowser() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();

  const tagSel = useMemo(() => sp.getAll("tag"), [sp]);
  const songSel = useMemo(() => sp.getAll("song"), [sp]);
  const projectSel = useMemo(() => sp.getAll("project"), [sp]);
  const proposed = sp.get("proposed") === "1";
  const sort = sp.get("sort") ?? "";
  const qParam = sp.get("q") ?? "";

  const [q, setQ] = useState(qParam);
  const [data, setData] = useState<ApiResponse | null>(null);
  const [index, setIndex] = useState<IndexInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Row | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  // Select mode: tap cards to pick clips to send to the phone (Share sheet).
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ClipRef[]>([]);
  const pickedIds = useMemo(() => new Set(picked.map((c) => c.id)), [picked]);
  const togglePick = (c: Row) =>
    setPicked((cur) => (cur.some((x) => x.id === c.id) ? cur.filter((x) => x.id !== c.id) : [...cur, { id: c.id, filename: c.filename }]));
  const endSelect = () => {
    setSelecting(false);
    setPicked([]);
  };
  const reqId = useRef(0);

  const setParams = useCallback(
    (mut: (p: URLSearchParams) => void) => {
      const p = new URLSearchParams(sp.toString());
      mut(p);
      router.replace(`${pathname}?${p.toString()}`, { scroll: false });
    },
    [sp, router, pathname],
  );

  const toggleParam = (key: string, id: string) =>
    setParams((p) => {
      const cur = p.getAll(key);
      p.delete(key);
      for (const v of cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]) p.append(key, v);
    });

  // Debounce the search box into the URL.
  useEffect(() => {
    if (q === qParam) return;
    const h = setTimeout(
      () =>
        setParams((p) => {
          if (q.trim()) p.set("q", q.trim());
          else p.delete("q");
        }),
      300,
    );
    return () => clearTimeout(h);
  }, [q, qParam, setParams]);

  useEffect(() => {
    const id = ++reqId.current;
    const p = new URLSearchParams(sp.toString());
    if (!index) p.set("include", "index");
    setLoading(true);
    fetch(`/api/library/clips?${p.toString()}`)
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
        return body as ApiResponse;
      })
      .then((body) => {
        if (id !== reqId.current) return;
        if (body.index) setIndex(body.index);
        setData(body);
        setError(null);
      })
      .catch((e) => id === reqId.current && setError(String(e.message ?? e)))
      .finally(() => id === reqId.current && setLoading(false));
    // index is only needed once; don't refetch when it arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sp]);

  const facet = useMemo(() => {
    const m = (list: FacetCount[] | undefined) => new Map((list ?? []).map((f) => [f.id, f]));
    return { tags: m(data?.facets.tags), songs: m(data?.facets.songs), projects: m(data?.facets.projects) };
  }, [data]);

  const tagById = useMemo(() => new Map((index?.tags ?? []).map((t) => [t.id, t])), [index]);
  const childrenOf = useMemo(() => {
    const m = new Map<string | null, TagNode[]>();
    for (const t of index?.tags ?? []) {
      const parent = t.parent_id && tagById.has(t.parent_id) ? t.parent_id : null;
      m.set(parent, [...(m.get(parent) ?? []), t]);
    }
    return m;
  }, [index, tagById]);

  const count = (f: FacetCount | undefined) => (f ? f.approved + (proposed ? f.proposed : 0) : 0);
  const anyFilter = tagSel.length || songSel.length || projectSel.length || qParam;

  // ── sidebar rows ──────────────────────────────────────────────────────────
  // Bars are scaled to the biggest count anywhere in the sidebar, so a glance
  // shows what dominates the library (or the current filtered slice).
  const maxCount = Math.max(
    1,
    ...[...facet.tags.values(), ...facet.songs.values(), ...(projectSel.length ? [] : facet.projects.values())].map(count),
  );

  const facetRow = ({
    id,
    label,
    n,
    selected,
    onClick,
    depth = 0,
    tone,
    isProposed,
    hasChildren,
    title,
  }: {
    id: string;
    label: string;
    n: number;
    selected: boolean;
    onClick: () => void;
    depth?: number;
    tone: string;
    isProposed?: boolean;
    hasChildren?: boolean;
    title?: string;
  }) => (
    <div key={id} className="flex items-center" style={{ paddingLeft: depth * 14 }}>
      {hasChildren ? (
        <button
          type="button"
          onClick={() => setCollapsed((c) => ({ ...c, [id]: !c[id] }))}
          className="w-4 text-[10px] text-zinc-400 shrink-0"
          aria-label={collapsed[id] ? "Expand" : "Collapse"}
        >
          {collapsed[id] ? "▸" : "▾"}
        </button>
      ) : (
        <span className="w-4 shrink-0" />
      )}
      <button
        type="button"
        onClick={onClick}
        title={title}
        disabled={!n && !selected}
        className={`group flex-1 min-w-0 flex items-center gap-2 rounded-md px-2 py-1 text-left text-sm ${
          selected
            ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900"
            : n
              ? "hover:bg-zinc-100 dark:hover:bg-zinc-800"
              : "opacity-40"
        }`}
      >
        <span className={`truncate ${isProposed ? "italic" : ""}`}>{label}</span>
        {isProposed && !selected && (
          <span className="text-[9px] uppercase tracking-wide text-zinc-400 shrink-0">new</span>
        )}
        <span className="ml-auto flex items-center gap-1.5 shrink-0">
          <span className="hidden sm:block w-12 h-1.5 rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
            <span className={`block h-full ${selected ? "bg-white/70 dark:bg-zinc-900/60" : tone}`} style={{ width: `${(n / maxCount) * 100}%` }} />
          </span>
          <span className="w-6 text-right text-xs tabular-nums opacity-70">{n}</span>
        </span>
      </button>
    </div>
  );

  const BAR: Record<string, string> = {
    people: "bg-sky-400",
    songs: "bg-violet-400",
    brand: "bg-pink-400",
    video_type: "bg-emerald-400",
    activity: "bg-amber-400",
    topic: "bg-zinc-400",
    place: "bg-teal-400",
    flag: "bg-red-400",
    projects: "bg-zinc-300",
  };

  const renderTag = (t: TagNode, depth: number, tone: string): React.ReactNode => {
    const kids = (childrenOf.get(t.id) ?? []).slice().sort((a, b) => count(facet.tags.get(b.id)) - count(facet.tags.get(a.id)) || a.name.localeCompare(b.name));
    const f = facet.tags.get(t.id);
    // Hide proposed-only tags unless the toggle is on.
    if (!proposed && t.status === "proposed" && !(f?.approved)) return null;
    return (
      <div key={t.id}>
        {facetRow({ id: t.id, label: t.name, n: count(f), selected: tagSel.includes(t.id), onClick: () => toggleParam("tag", t.id), depth: depth, tone: tone, isProposed: t.status === "proposed", hasChildren: kids.length > 0, title: t.definition ?? undefined })}
        {!collapsed[t.id] && kids.map((k) => renderTag(k, depth + 1, tone))}
      </div>
    );
  };

  const sidebar = (
    <div className="flex flex-col gap-5">
      <label className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300 select-none">
        <input
          type="checkbox"
          checked={proposed}
          onChange={() => setParams((p) => (proposed ? p.delete("proposed") : p.set("proposed", "1")))}
        />
        Include tags the librarian is unsure about
      </label>
      <p className="-mt-3 text-[11px] text-zinc-400">✦ added by the librarian, not reviewed yet · dashed = unsure</p>
      {SECTIONS.map((sec) => {
        let rows: React.ReactNode[] = [];
        if (sec.key === "songs") {
          rows = (index?.songs ?? [])
            .map((s) => ({ s, n: count(facet.songs.get(s.id)) }))
            .filter(({ s, n }) => n || songSel.includes(s.id))
            .sort((a, b) => b.n - a.n || a.s.title.localeCompare(b.s.title))
            .map(({ s, n }) => (
              facetRow({ id: s.id, label: s.title, n: n, tone: BAR.songs, selected: songSel.includes(s.id), onClick: () => toggleParam("song", s.id) })
            ));
        } else if (sec.key === "projects") {
          rows = (index?.projects ?? [])
            .map((p) => ({ p, n: count(facet.projects.get(p.id)) }))
            .filter(({ p, n }) => n || projectSel.includes(p.id))
            .sort((a, b) => b.n - a.n || a.p.name.localeCompare(b.p.name))
            .map(({ p, n }) => (
              facetRow({ id: p.id, label: p.name, n: n, tone: BAR.projects, selected: projectSel.includes(p.id), onClick: () => toggleParam("project", p.id) })
            ));
        } else {
          const roots = (childrenOf.get(null) ?? [])
            .filter((t) => sec.kinds?.includes(t.kind))
            .sort((a, b) => count(facet.tags.get(b.id)) - count(facet.tags.get(a.id)) || a.name.localeCompare(b.name));
          rows = roots.map((t) => renderTag(t, 0, BAR[sec.key] ?? "bg-zinc-400")).filter(Boolean);
        }
        if (!rows.length) return null;
        const secOpen = !collapsed[`sec:${sec.key}`];
        return (
          <section key={sec.key} className="flex flex-col gap-0.5">
            <button
              type="button"
              onClick={() => setCollapsed((c) => ({ ...c, [`sec:${sec.key}`]: !c[`sec:${sec.key}`] }))}
              className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400 mb-1"
            >
              <span className="w-3">{secOpen ? "▾" : "▸"}</span>
              {sec.label}
              <span className="font-normal normal-case tracking-normal">· {rows.length}</span>
            </button>
            {secOpen && rows}
          </section>
        );
      })}
    </div>
  );

  // ── selected-filter chips ────────────────────────────────────────────────
  const chips: { key: string; id: string; label: string; tone: string }[] = [
    ...tagSel.map((id) => {
      const t = tagById.get(id);
      return { key: "tag", id, label: t?.name ?? "tag", tone: KIND_CHIP[t?.kind ?? "default"] ?? KIND_CHIP.default };
    }),
    ...songSel.map((id) => ({ key: "song", id, label: index?.songs.find((s) => s.id === id)?.title ?? "song", tone: KIND_CHIP.song })),
    ...projectSel.map((id) => ({ key: "project", id, label: index?.projects.find((p) => p.id === id)?.name ?? "project", tone: KIND_CHIP.project })),
  ];

  const renderCard = (c: Row) => (
    <li
      key={c.id}
      className={`flex flex-col rounded-xl border overflow-hidden bg-white dark:bg-zinc-900 ${
        selecting && pickedIds.has(c.id)
          ? "border-blue-600 ring-2 ring-blue-600"
          : "border-zinc-200 dark:border-zinc-800"
      }`}
    >
      <button
        type="button"
        onClick={() => (selecting ? togglePick(c) : setOpen(c))}
        aria-pressed={selecting ? pickedIds.has(c.id) : undefined}
        aria-label={selecting ? `Select ${c.filename ?? "clip"}` : undefined}
        className="relative block bg-zinc-100 dark:bg-zinc-800 aspect-video"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={`/api/clips/${c.id}/thumbnail${c.match?.timestamp != null ? `?t=${Math.max(0.1, c.match.timestamp)}` : ""}`}
          alt=""
          loading="lazy"
          className="absolute inset-0 w-full h-full object-cover"
          onError={(e) => ((e.currentTarget as HTMLImageElement).style.visibility = "hidden")}
        />
        {c.duration_secs != null && (
          <span className="absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[11px] text-white tabular-nums">
            {fmtDur(c.duration_secs)}
          </span>
        )}
        {c.match?.timestamp != null && (
          <span className="absolute bottom-1.5 left-1.5 rounded bg-yellow-300 px-1.5 py-0.5 text-[11px] text-black tabular-nums">
            @ {fmtDur(c.match.timestamp)}
          </span>
        )}
        {selecting && (
          <span
            className={`absolute top-2 left-2 flex h-7 w-7 items-center justify-center rounded-full border-2 text-sm font-bold ${
              pickedIds.has(c.id) ? "border-accent bg-accent text-ink" : "border-white bg-black/30 text-transparent"
            }`}
            aria-hidden
          >
            ✓
          </span>
        )}
      </button>
      <div className="flex flex-col gap-1.5 p-3 min-w-0">
        <div className="flex items-baseline gap-2 min-w-0">
          <span className="font-mono text-xs truncate">{c.filename}</span>
          <span className="ml-auto text-[11px] text-zinc-500 shrink-0">{fmtDate(c.recorded_at ?? c.created_at)}</span>
        </div>
        <button
          type="button"
          onClick={() => toggleParam("project", c.project_id)}
          className="text-left text-xs text-zinc-500 dark:text-zinc-400 truncate hover:underline"
        >
          {c.project_name}
        </button>
        {c.visual_description && (
          <p className="text-xs text-zinc-500 dark:text-zinc-400 line-clamp-2">{c.visual_description}</p>
        )}
        {showsMatch(c.match) && (
          <p className="text-xs text-zinc-700 dark:text-zinc-300 line-clamp-2">
            <span className="mr-1 text-[10px] uppercase tracking-wide text-zinc-400">{MATCH_LABEL[c.match.kind] ?? c.match.kind}</span>
            <Snippet text={c.match.snippet} />
          </p>
        )}
        <div className="flex flex-wrap gap-1 pt-0.5">
          {c.songs.map((s) => (
            <button
              key={s.song_id}
              type="button"
              onClick={() => toggleParam("song", s.song_id)}
              className={`rounded-full px-2 py-0.5 text-[11px] ${KIND_CHIP.song} ${s.status === "proposed" ? "border border-dashed border-current opacity-80" : ""}`}
            >
              ♪ {s.title}
            </button>
          ))}
          {dedupeTags(c).map((t) => {
            const tag = tagById.get(t.tag_id);
            if (!tag) return null;
            return (
              <button
                key={t.tag_id}
                type="button"
                title={[t.unreviewed ? "Added by the librarian, not reviewed yet" : null, tag.definition, t.note].filter(Boolean).join(" · ") || undefined}
                onClick={() => toggleParam("tag", t.tag_id)}
                className={`rounded-full px-2 py-0.5 text-[11px] ${KIND_CHIP[tag.kind] ?? KIND_CHIP.default} ${t.status === "proposed" ? "border border-dashed border-current opacity-80" : ""}`}
              >
                {t.unreviewed && <span aria-label="from the librarian">✦ </span>}
                {tag.name}
                {t.moments > 0 && <span className="opacity-60"> · {t.moments} moment{t.moments > 1 ? "s" : ""}</span>}
              </button>
            );
          })}
        </div>
      </div>
    </li>
  );

  return (
    <div className="flex flex-col md:flex-row flex-1 min-h-0">
      {/* Sidebar */}
      <aside className="md:w-80 md:shrink-0 md:border-r border-b md:border-b-0 border-zinc-200 dark:border-zinc-800 p-4 md:overflow-y-auto md:max-h-[calc(100vh-57px)] md:sticky md:top-0">
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search tags, songs, what's said or seen…"
          className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-sm"
        />
        <button
          type="button"
          className="md:hidden mt-3 text-xs text-zinc-600 dark:text-zinc-300 underline"
          onClick={() => setShowFilters((v) => !v)}
        >
          {showFilters ? "Hide tags" : "Browse tags"}
        </button>
        <div className={`${showFilters ? "block" : "hidden"} md:block mt-4`}>{index ? sidebar : <p className="text-xs text-zinc-500">Loading tags…</p>}</div>
      </aside>

      {/* Results */}
      <section className="flex-1 min-w-0 p-4 flex flex-col gap-4">
        {data && !data.tags_available && (
          <p className="rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
            Tags show up here once the librarian has tagged the library. Until then you can browse by song and
            project, and search what&apos;s said or seen.
          </p>
        )}
        {data && data.tags_available && !proposed && (data.facets.tags.some((f) => f.proposed > 0) || (index?.tags.length ?? 0) > 0) && !data.facets.tags.some((f) => f.approved > 0) && (
          <p className="rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-2 text-xs text-zinc-600 dark:text-zinc-300">
            No tags are live yet.{" "}
            <button type="button" className="underline" onClick={() => setParams((p) => p.set("proposed", "1"))}>
              Show the librarian&apos;s proposed tags
            </button>
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium tabular-nums">
            {data ? `${data.total} clip${data.total === 1 ? "" : "s"}` : "…"}
          </span>
          {loading && <span className="text-xs text-zinc-400">updating…</span>}
          {chips.map((c) => (
            <button
              key={`${c.key}:${c.id}`}
              type="button"
              onClick={() => toggleParam(c.key, c.id)}
              className={`rounded-full px-2.5 py-1 text-xs ${c.tone}`}
            >
              {c.label} ✕
            </button>
          ))}
          {qParam && (
            <button
              type="button"
              onClick={() => {
                setQ("");
                setParams((p) => p.delete("q"));
              }}
              className="rounded-full px-2.5 py-1 text-xs bg-yellow-100 text-yellow-900 dark:bg-yellow-900/40 dark:text-yellow-100"
            >
              “{qParam}” ✕
            </button>
          )}
          {anyFilter ? (
            <button
              type="button"
              onClick={() => {
                setQ("");
                setParams((p) => ["tag", "song", "project", "q"].forEach((k) => p.delete(k)));
              }}
              className="text-xs text-zinc-500 underline"
            >
              clear all
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => (selecting ? endSelect() : setSelecting(true))}
            className={`ml-auto rounded-full px-3 py-1 text-xs font-medium ${
              selecting
                ? "bg-accent text-ink"
                : "border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200"
            }`}
          >
            {selecting ? "Done" : "Select to share"}
          </button>
          <label className="flex items-center gap-1.5 text-xs text-zinc-500">
            Sort
            <select
              value={sort || (qParam ? "relevance" : "newest")}
              onChange={(e) => setParams((p) => p.set("sort", e.target.value))}
              className="rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1 text-xs"
            >
              {SORTS.filter(([k]) => k !== "relevance" || qParam).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {error && <p className="text-sm text-red-600">{error}</p>}
        {data?.warnings?.length ? <p className="text-xs text-zinc-400">{data.warnings.join(" · ")}</p> : null}

        {data && data.clips.length === 0 && !loading && (
          <p className="py-12 text-center text-sm text-zinc-500">No clips match. Try removing a filter.</p>
        )}
        {selecting && (
          <p className="-mt-2 text-xs text-zinc-500">
            Tap clips to pick them, then Share to save them to your phone or send them to Edits.
          </p>
        )}
        <ul className={`grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 ${selecting ? "pb-40" : ""}`}>
          {data?.clips.map((c) => renderCard(c))}
        </ul>
      </section>

      {selecting && (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-zinc-200 dark:border-zinc-800 bg-white/95 dark:bg-zinc-900/95 backdrop-blur px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="mx-auto flex max-w-3xl flex-col gap-2">
            <div className="flex items-center gap-3 text-sm">
              <span className="font-medium tabular-nums">
                {picked.length ? `${picked.length} selected` : "Tap clips to select"}
              </span>
              {picked.length > 0 && (
                <button type="button" onClick={() => setPicked([])} className="text-xs text-zinc-500 underline">
                  Clear
                </button>
              )}
              <button type="button" onClick={endSelect} className="ml-auto text-xs text-zinc-500 underline">
                Cancel
              </button>
            </div>
            <ShareClips clips={picked} />
          </div>
        </div>
      )}

      {open && <ClipModal clip={open} tagById={tagById} onClose={() => setOpen(null)} onTag={(id) => { setOpen(null); toggleParam("tag", id); }} />}
    </div>
  );
}

/** One chip per tag; time-ranged uses (moments) are counted on the chip. */
function dedupeTags(c: Row) {
  const m = new Map<string, { tag_id: string; status: "approved" | "proposed"; note: string | null; moments: number; unreviewed: boolean }>();
  for (const t of c.tags) {
    const cur = m.get(t.tag_id) ?? { tag_id: t.tag_id, status: t.status, note: t.note, moments: 0, unreviewed: true };
    if (t.status === "approved") cur.status = "approved";
    if (!t.unreviewed) cur.unreviewed = false;
    if (t.start_s != null) cur.moments++;
    m.set(t.tag_id, cur);
  }
  return [...m.values()];
}

function ClipModal({
  clip,
  tagById,
  onClose,
  onTag,
}: {
  clip: Row;
  tagById: Map<string, TagNode>;
  onClose: () => void;
  onTag: (id: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const seek = (t: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = t;
    void v.play().catch(() => {});
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const start = clip.match?.timestamp ?? 0;
  const moments = clip.tags.filter((t) => t.start_s != null).sort((a, b) => (a.start_s ?? 0) - (b.start_s ?? 0));
  const whole = dedupeTags(clip);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div
        className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white dark:bg-zinc-900 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <video
          ref={videoRef}
          src={`/api/clips/${clip.id}/media#t=${start}`}
          controls
          playsInline
          preload="metadata"
          className="w-full max-h-[55vh] bg-black"
        />
        <div className="flex flex-col gap-3 p-4">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-sm">{clip.filename}</span>
            <span className="text-xs text-zinc-500">
              {fmtDur(clip.duration_secs)} · {fmtDate(clip.recorded_at ?? clip.created_at)}
            </span>
            <button type="button" onClick={onClose} className="ml-auto text-zinc-400 text-sm" aria-label="Close">
              ✕
            </button>
          </div>
          <ShareClips clips={[{ id: clip.id, filename: clip.filename }]} compact />
          <Link href={`/projects/${clip.project_id}`} className="text-xs text-zinc-500 underline">
            Open project “{clip.project_name}”
          </Link>
          {showsMatch(clip.match) && (
            <p className="text-sm">
              <span className="mr-1 text-[10px] uppercase tracking-wide text-zinc-400">{MATCH_LABEL[clip.match.kind] ?? clip.match.kind}</span>
              {clip.match.timestamp != null && (
                <button type="button" onClick={() => seek(clip.match!.timestamp!)} className="mr-1 text-xs underline tabular-nums">
                  {fmtDur(clip.match.timestamp)}
                </button>
              )}
              <Snippet text={clip.match.snippet} />
            </p>
          )}
          {clip.visual_description && <p className="text-sm text-zinc-600 dark:text-zinc-300">{clip.visual_description}</p>}
          {(whole.length > 0 || clip.songs.length > 0) && (
            <div className="flex flex-wrap gap-1">
              {clip.songs.map((s) => (
                <span key={s.song_id} className={`rounded-full px-2 py-0.5 text-xs ${KIND_CHIP.song} ${s.status === "proposed" ? "border border-dashed border-current" : ""}`}>
                  ♪ {s.title}
                  {s.status === "proposed" ? " (proposed)" : ""}
                </span>
              ))}
              {whole.map((t) => {
                const tag = tagById.get(t.tag_id);
                if (!tag) return null;
                return (
                  <button
                    key={t.tag_id}
                    type="button"
                    onClick={() => onTag(t.tag_id)}
                    className={`rounded-full px-2 py-0.5 text-xs ${KIND_CHIP[tag.kind] ?? KIND_CHIP.default} ${t.status === "proposed" ? "border border-dashed border-current" : ""}`}
                  >
                    {t.unreviewed && "✦ "}
                    {tag.name}
                    {t.status === "proposed" ? " (needs your call)" : t.unreviewed ? " (from the librarian)" : ""}
                  </button>
                );
              })}
            </div>
          )}
          {moments.length > 0 && (
            <div className="flex flex-col gap-1">
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Moments</h3>
              <ul className="flex flex-col divide-y divide-zinc-100 dark:divide-zinc-800">
                {moments.map((m, i) => (
                  <li key={i} className="flex items-baseline gap-2 py-1.5 text-sm">
                    <button type="button" onClick={() => seek(m.start_s ?? 0)} className="text-xs underline tabular-nums shrink-0">
                      {fmtDur(m.start_s)}–{fmtDur(m.end_s)}
                    </button>
                    <span className="text-xs text-zinc-500 shrink-0">{tagById.get(m.tag_id)?.name}</span>
                    <span className="text-zinc-700 dark:text-zinc-300">{m.note}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
