"use client";

import { useEffect, useMemo, useState } from "react";

// "Add a tag" sheet on the clip player: pick a song, a person, or any other
// tag for the whole clip. Tapping something already on the clip takes it off.
// Songs are clip_songs links (POST /api/catalog/songs/{id}/clips, method
// "human"); everything else is a whole-clip clip_tag (POST /api/clips/{id}/tags).

export type TagNode = { id: string; name: string; kind: string; path: string; status: string; children: TagNode[] };
export type SongOption = { id: string; title: string; album: string | null };
export type OnClip = {
  /** tag_id → clip_tag id, whole-clip tags only */
  tags: Map<string, string>;
  /** song_id → linked */
  songs: Set<string>;
};

type Tab = "song" | "person" | "other";

const KIND_LABEL: Record<string, string> = {
  session: "Session",
  pet: "Pet",
  place: "Place",
  activity: "Activity",
  video_type: "Video type",
  brand: "Brand",
  topic: "Topic",
  custom: "Tag",
};

const Check = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
);

export function AddTagSheet({
  clipId,
  tree,
  songs,
  onClip,
  onClose,
  onChanged,
  onToast,
}: {
  clipId: string;
  tree: TagNode[];
  songs: SongOption[];
  onClip: OnClip;
  onClose: () => void;
  /** A change was saved: reload the clip's tags. */
  onChanged: (opts: { newTag: boolean }) => void;
  /** Say what happened, straight away (the tap updates before the save). */
  onToast: (msg: string) => void;
}) {
  const [tab, setTab] = useState<Tab>("song");
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Optimistic state: a tap flips the tick at once; the save runs behind it
  // and only undoes the flip if it fails. Cleared when fresh tags arrive.
  const [overrides, setOverrides] = useState<Map<string, boolean>>(new Map());
  const [pending, setPending] = useState<Set<string>>(new Set());
  useEffect(() => setOverrides(new Map()), [onClip]);
  const isOn = (key: string, actual: boolean) => (overrides.has(key) ? overrides.get(key)! : actual);

  useEffect(() => setQ(""), [tab]);

  const flat = useMemo(() => {
    const out: TagNode[] = [];
    const walk = (ns: TagNode[]) =>
      ns.forEach((n) => {
        if (n.status !== "archived" && n.status !== "rejected") out.push(n);
        walk(n.children);
      });
    walk(tree);
    return out;
  }, [tree]);

  const needle = q.trim().toLowerCase();
  const match = (s: string) => !needle || s.toLowerCase().includes(needle);

  const people = flat.filter((n) => n.kind === "person" && n.children.length === 0 && match(n.name));
  const others = flat
    .filter((n) => n.kind !== "person" && n.kind !== "flag" && (match(n.name) || match(n.path)))
    .sort((a, b) => a.path.localeCompare(b.path));
  const songList = songs.filter((s) => match(s.title));
  const exact = (list: { name?: string; title?: string }[]) =>
    list.some((x) => (x.name ?? x.title ?? "").toLowerCase() === needle);

  const run = async (key: string, on: boolean, fn: () => Promise<Response>, msg: string, newTag = false) => {
    if (pending.has(key)) return;
    setPending((p) => new Set(p).add(key));
    setOverrides((o) => new Map(o).set(key, on));
    setError(null);
    onToast(msg);
    try {
      const res = await fn();
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      onChanged({ newTag });
    } catch (err) {
      setOverrides((o) => {
        const n = new Map(o);
        n.delete(key);
        return n;
      });
      setError(`Couldn't save that: ${(err as Error).message}`);
    } finally {
      setPending((p) => {
        const n = new Set(p);
        n.delete(key);
        return n;
      });
    }
  };

  const json = (url: string, method: string, body?: unknown) =>
    fetch(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });

  const toggleTag = (path: string, name: string, kind?: string, tagId?: string) => {
    const key = tagId ? `t:${tagId}` : `p:${path.toLowerCase()}`;
    const existing = tagId ? onClip.tags.get(tagId) : undefined;
    const on = isOn(key, !!existing);
    if (on) {
      // Added a moment ago and not reloaded yet: wait for its id.
      if (!existing) return;
      return run(key, false, () => json(`/api/clip-tags/${existing}`, "DELETE"), `Removed ${name}`);
    }
    return run(
      key,
      true,
      () => json(`/api/clips/${clipId}/tags`, "POST", { tag: path, ...(kind ? { kind } : {}) }),
      `Added ${name}`,
      !tagId,
    );
  };

  const toggleSong = (s: SongOption) => {
    const key = `s:${s.id}`;
    const on = isOn(key, onClip.songs.has(s.id));
    return run(
      key,
      !on,
      () =>
        json(`/api/catalog/songs/${s.id}/clips`, "POST", {
          clip_id: clipId,
          method: "human",
          status: on ? "rejected" : "confirmed",
        }),
      on ? `Removed ${s.title}` : `Added ${s.title}`,
    );
  };

  const tabs: { id: Tab; label: string }[] = [
    { id: "song", label: "Song" },
    { id: "person", label: "Person" },
    { id: "other", label: "Other" },
  ];

  const row = "flex min-h-12 w-full items-center gap-3 rounded-2xl px-3 text-left transition-colors active:bg-mist disabled:opacity-50";
  const tick = (on: boolean) => (
    <span
      className={`ml-auto flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${
        on ? "bg-accent text-ink" : "border-[1.5px] border-zinc-300"
      }`}
    >
      {on && <Check />}
    </span>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Add a tag"
        onClick={(e) => e.stopPropagation()}
        className="animate-sheet flex max-h-[85svh] w-full max-w-lg flex-col rounded-t-[26px] bg-white px-5 pt-2.5 pb-[max(20px,env(safe-area-inset-bottom))] text-ink shadow-[0_-8px_30px_rgba(0,0,0,0.25)]"
      >
        <span className="mx-auto mb-3 block h-[5px] w-9 shrink-0 rounded-full bg-line" />
        <div className="flex items-baseline justify-between">
          <h2 className="font-serif text-[32px] leading-[1.05]">Add a tag</h2>
          <button type="button" onClick={onClose} className="text-[15px] font-semibold">
            Done
          </button>
        </div>
        <p className="mt-1 text-[13px] text-muted">For the whole clip. Tap again to take it off.</p>

        <div className="mt-4 grid grid-cols-3 gap-1 rounded-full bg-mist p-1" role="tablist">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`h-9 rounded-full text-[14px] font-semibold transition-colors ${
                tab === t.id ? "bg-white shadow-sm" : "text-muted"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={tab === "song" ? "Search songs" : tab === "person" ? "Search or add a name" : "Search or make a tag"}
          aria-label="Search"
          maxLength={120}
          className="mt-3 min-h-11 w-full shrink-0 rounded-full bg-mist px-4 text-base outline-none focus:ring-2 focus:ring-ink"
        />

        <div className="-mx-2 mt-2 min-h-[200px] overflow-y-auto px-0">
          {tab === "song" && (
            <ul>
              {songList.map((s) => {
                const on = isOn(`s:${s.id}`, onClip.songs.has(s.id));
                return (
                  <li key={s.id}>
                    <button type="button" onClick={() => toggleSong(s)} className={row}>
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[15px]">♪</span>
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate text-[15px] font-medium">{s.title}</span>
                        {s.album && <span className="truncate text-xs text-muted">{s.album}</span>}
                      </span>
                      {tick(on)}
                    </button>
                  </li>
                );
              })}
              {songList.length === 0 && (
                <li className="px-3 py-6 text-center text-sm text-muted">
                  No song by that name. Add it on the Songs tab first.
                </li>
              )}
            </ul>
          )}

          {tab === "person" && (
            <div className="grid grid-cols-4 gap-x-2 gap-y-3.5 px-2 pt-2">
              {people.map((p) => {
                const on = isOn(`t:${p.id}`, onClip.tags.has(p.id));
                return (
                  <button
                    key={p.id}
                    type="button"
                   
                    onClick={() => toggleTag(p.path, p.name, "person", p.id)}
                    className="flex flex-col items-center gap-1.5 transition-transform active:scale-95 disabled:opacity-50"
                  >
                    <span
                      className={`relative flex h-14 w-14 items-center justify-center rounded-full text-xl font-semibold ${
                        on ? "bg-accent" : "bg-mist"
                      }`}
                    >
                      {p.name.charAt(0)}
                      {on && (
                        <span className="absolute -right-0.5 -bottom-0.5 flex h-5 w-5 items-center justify-center rounded-full border-2 border-white bg-ink text-white">
                          <Check />
                        </span>
                      )}
                    </span>
                    <span className="max-w-full truncate text-[13px] font-medium">{p.name}</span>
                  </button>
                );
              })}
              {needle && !exact(people) && (
                <button
                  type="button"
                 
                  onClick={() => toggleTag(`People/${q.trim()}`, q.trim(), "person")}
                  className="flex flex-col items-center gap-1.5 transition-transform active:scale-95"
                >
                  <span className="flex h-14 w-14 items-center justify-center rounded-full border-[1.5px] border-dashed border-zinc-300 text-xl">
                    +
                  </span>
                  <span className="max-w-full truncate text-[13px] font-medium">{q.trim()}</span>
                </button>
              )}
              {people.length === 0 && !needle && (
                <p className="col-span-4 py-6 text-center text-sm text-muted">Type a name to add the first person.</p>
              )}
            </div>
          )}

          {tab === "other" && (
            <ul>
              {needle && !exact(others) && (
                <li>
                  <button type="button" onClick={() => toggleTag(q.trim(), q.trim())} className={row}>
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-[1.5px] border-dashed border-zinc-300">
                      +
                    </span>
                    <span className="text-[15px] font-medium">Make “{q.trim()}”</span>
                  </button>
                </li>
              )}
              {others.slice(0, 80).map((n) => {
                const on = isOn(`t:${n.id}`, onClip.tags.has(n.id));
                const parent = n.path.split(/\s*\/\s*/).slice(0, -1).join(" / ");
                return (
                  <li key={n.id}>
                    <button type="button" onClick={() => toggleTag(n.path, n.name, undefined, n.id)} className={row}>
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate text-[15px] font-medium">{n.name}</span>
                        <span className="truncate text-xs text-muted">
                          {[KIND_LABEL[n.kind] ?? n.kind, parent].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                      {tick(on)}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      </div>
    </div>
  );
}
