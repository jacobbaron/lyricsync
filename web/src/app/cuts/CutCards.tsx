"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { canShareFiles, MAX_SHARE_BYTES } from "@/app/library/useClipShare";

// Client pieces of the Cuts tab (mobile redesign, phase 5): the save-to-phone
// button on each poster, and live cards for cuts that are rendering or failed.

function Poster({ src, className }: { src: string | null; className: string }) {
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" loading="lazy" className={`${className} bg-mist object-cover`} />
  ) : (
    <span className={`${className} block bg-mist`} />
  );
}

function clock(secs: number) {
  const m = Math.floor(secs / 60);
  return `${m}:${String(Math.floor(secs % 60)).padStart(2, "0")}`;
}

const DownIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v12M7 11l5 5 5-5M5 20h14" /></svg>
);
const CheckIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
);

type SaveState =
  | { phase: "idle" }
  | { phase: "loading"; frac: number | null }
  | { phase: "ready"; file: File }
  | { phase: "saved" }
  | { phase: "error" };

/**
 * Round "save" button on a poster. Phones get the share sheet (Save Video,
 * Edits, AirDrop): Safari only allows navigator.share() inside a tap, and the
 * download uses that tap up, so the first tap loads the cut (a progress ring)
 * and the button turns orange; the second tap opens the sheet. Elsewhere it
 * downloads the file.
 */
export function SaveCutButton({ storyId, title }: { storyId: string; title: string }) {
  const [state, setState] = useState<SaveState>({ phase: "idle" });
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const download = async () => {
    const res = await fetch(`/api/stories/${storyId}/signed-url`);
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.download_url) throw new Error(body.error ?? `HTTP ${res.status}`);
    window.location.href = body.download_url as string;
    setState({ phase: "saved" });
  };

  const load = async () => {
    const ctl = new AbortController();
    abort.current = ctl;
    setState({ phase: "loading", frac: null });
    const res = await fetch(`/api/stories/${storyId}/video`, { signal: ctl.signal });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get("Content-Length")) || null;
    if (total && total > MAX_SHARE_BYTES) {
      void res.body.cancel();
      return download();
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      setState({ phase: "loading", frac: total ? loaded / total : null });
    }
    const name = `${title.replace(/[^\w\- ]+/g, "").trim() || "cut"}.mp4`;
    const file = new File(chunks as BlobPart[], name, { type: "video/mp4" });
    setState({ phase: "ready", file });
  };

  const onClick = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      if (state.phase === "loading") return;
      if (state.phase === "ready") {
        await navigator.share({ files: [state.file] });
        setState({ phase: "saved" });
        return;
      }
      if (!canShareFiles()) return await download();
      await load();
    } catch (err) {
      if ((err as Error).name === "AbortError") return setState(state.phase === "ready" ? state : { phase: "idle" });
      setState({ phase: "error" });
    }
  };

  const ready = state.phase === "ready";
  const frac = state.phase === "loading" ? state.frac : null;
  const label =
    state.phase === "loading" ? "Loading cut" : ready ? "Save to phone" : state.phase === "saved" ? "Saved" : state.phase === "error" ? "Couldn't load, try again" : "Save cut";

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={`absolute right-2.5 bottom-2.5 flex h-10 w-10 items-center justify-center rounded-full shadow-sm transition-transform active:scale-90 ${
        ready ? "animate-pop bg-accent text-ink ring-4 ring-accent-soft" : state.phase === "error" ? "bg-red-600 text-white" : "bg-white/95 text-ink"
      }`}
    >
      {state.phase === "loading" ? (
        <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true" className={frac == null ? "animate-spin" : ""}>
          <circle cx="13" cy="13" r="10" fill="none" stroke="currentColor" strokeOpacity="0.15" strokeWidth="3" />
          <circle
            cx="13" cy="13" r="10" fill="none" stroke="#FF5A1F" strokeWidth="3" strokeLinecap="round"
            strokeDasharray={`${2 * Math.PI * 10}`}
            strokeDashoffset={`${2 * Math.PI * 10 * (1 - (frac ?? 0.25))}`}
            transform="rotate(-90 13 13)"
          />
        </svg>
      ) : state.phase === "saved" ? (
        <CheckIcon />
      ) : (
        <DownIcon />
      )}
    </button>
  );
}

/** A cut that is rendering: an animated bar and the time so far; checks the
 * status every few seconds and refreshes the page when it finishes. */
export function RenderingCard({
  storyId,
  title,
  cover,
  startedAt,
}: {
  storyId: string;
  title: string;
  cover: string | null;
  startedAt: string | null;
}) {
  const router = useRouter();
  const [now, setNow] = useState(() => Date.now());
  const [finished, setFinished] = useState(false);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(async () => {
      const r = await fetch(`/api/stories/${storyId}`).catch(() => null);
      const d = r?.ok ? await r.json().catch(() => null) : null;
      const status = d?.status;
      if (status === "done") {
        // A moment to celebrate, then the poster takes the card's place.
        setFinished(true);
        clearInterval(poll);
        setTimeout(() => router.refresh(), 1400);
      } else if (status && status !== "rendering") router.refresh();
    }, 5000);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [storyId, router]);
  const since = startedAt ? Math.max(0, (now - Date.parse(startedAt)) / 1000) : null;

  return (
    <Link
      href={`/stories/${storyId}`}
      className={`relative flex items-center gap-3 rounded-2xl border p-3 transition-colors md:max-w-md ${
        finished ? "border-accent bg-accent-soft/40" : "border-line"
      }`}
    >
      <span className="relative shrink-0">
        <Poster src={cover} className={`h-[72px] w-[54px] rounded-xl ${finished ? "animate-pop" : ""}`} />
        {finished &&
          Array.from({ length: 10 }, (_, k) => (
            <span
              key={k}
              aria-hidden="true"
              className={`animate-burst absolute top-1/2 left-1/2 h-2 w-2 rounded-full ${k % 3 === 0 ? "bg-ink" : "bg-accent"}`}
              style={{ ["--a" as string]: `${k * 36}deg` }}
            />
          ))}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-2">
        <span className="truncate text-[15px] font-semibold">{title}</span>
        <span className="relative h-1.5 overflow-hidden rounded-full bg-mist">
          {finished ? (
            <span className="absolute inset-0 rounded-full bg-accent transition-all" />
          ) : (
            <span className="animate-indeterminate absolute inset-y-0 w-1/3 rounded-full bg-accent" />
          )}
        </span>
        <span className={`text-xs tabular-nums ${finished ? "font-semibold text-ink" : "text-muted"}`} role="status">
          {finished ? "Ready ✓" : `Rendering${since != null && since < 3600 ? ` · ${clock(since)} so far` : ""}`}
        </span>
      </span>
    </Link>
  );
}

/** A cut whose render failed, with a one-tap retry. */
export function FailedCard({ storyId, title, cover, message }: { storyId: string; title: string; cover: string | null; message: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const retry = async () => {
    setBusy(true);
    setErr(null);
    const r = await fetch(`/api/stories/${storyId}/render`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }).catch(() => null);
    if (r?.ok) router.refresh();
    else {
      setErr("Couldn't start it. Try again in a moment.");
      setBusy(false);
    }
  };
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-line p-3 md:max-w-md">
      <Link href={`/stories/${storyId}`} className="shrink-0">
        <Poster src={cover} className="h-[72px] w-[54px] rounded-xl opacity-60" />
      </Link>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-[15px] font-semibold">{title}</span>
        <span className="line-clamp-2 text-xs text-muted">{err ?? `Render didn't finish${message ? `: ${message}` : "."}`}</span>
      </span>
      <button type="button" onClick={retry} disabled={busy} className="btn-ink shrink-0 !min-h-9 !px-4 text-sm">
        {busy ? "Starting…" : "Try again"}
      </button>
    </div>
  );
}
