"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BackButton } from "@/components/BackButton";
import type { MulticamAngle, MulticamSong, MulticamTake } from "@/lib/songs/multicam";

// Multicam song player. The master bounce (an <audio>) is the clock; each
// phone video is muted and kept at clip_t = song_t - offset by a small
// drift-correcting loop (rate nudges for small drift, a seek for big jumps).
//
// All of a take's <video> elements stay mounted in one container, and the
// one-angle and grid layouts are only CSS on that container, so switching
// never reloads a video. On a switch the old angle stays on screen until the
// new one has a frame at the right time, so there's no black flash.

const SEEK_COOLDOWN_MS = 900;

function clock(t: number) {
  if (!isFinite(t) || t < 0) t = 0;
  const m = Math.floor(t / 60);
  return `${m}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
}

function firstAngle(angles: MulticamAngle[]) {
  return [...angles].sort((a, b) => a.songIn - b.songIn)[0]?.id ?? null;
}

function takeLabel(t: MulticamTake) {
  if (t.label) return t.label;
  if (t.startsAt != null) {
    const d = new Date(t.startsAt);
    return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })} · ${d
      .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
      .toLowerCase()}`;
  }
  return `${t.angles[0]?.filename.replace(/\.[^.]+$/, "") ?? "Pass"}`;
}

function isLive(a: MulticamAngle, songT: number) {
  const clipT = songT - a.offset;
  return songT >= a.songIn - 0.05 && songT <= a.songOut + 0.05 && clipT >= 0 && (a.clipDuration == null || clipT < a.clipDuration);
}

const ALL = "all";

export function MulticamPlayer({ song: songIn, initialTake }: { song: MulticamSong; initialTake: string | null }) {
  // Two phones of the same kind in one pass get numbered ("Drum phone 2").
  // "All takes" puts every angle of every take on the one bounce timeline,
  // each labelled with its take.
  const song = useMemo(() => {
    const takes = songIn.takes.map((t) => {
      const seen = new Map<string, number>();
      return {
        ...t,
        angles: t.angles.map((a) => {
          const n = (seen.get(a.phone) ?? 0) + 1;
          seen.set(a.phone, n);
          return n > 1 ? { ...a, phone: `${a.phone} ${n}` } : a;
        }),
      };
    });
    if (takes.length < 2) return { ...songIn, takes };
    const all: MulticamTake = {
      key: ALL,
      label: "All takes",
      startsAt: null,
      songIn: Math.min(...takes.map((t) => t.songIn)),
      songOut: Math.max(...takes.map((t) => t.songOut)),
      angles: takes.flatMap((t) =>
        t.angles.map((a) => ({ ...a, phone: `${a.phone} · ${t.label ? t.label.replace(/^Take /, "") : takeLabel(t)}` })),
      ),
    };
    return { ...songIn, takes: [all, ...takes] };
  }, [songIn]);

  const [takeKey, setTakeKey] = useState(
    () => song.takes.find((t) => t.key === initialTake)?.key ?? song.takes[0]?.key ?? null,
  );
  const take = song.takes.find((t) => t.key === takeKey) ?? null;
  const angles = useMemo(() => take?.angles ?? [], [take]);

  const [mode, setMode] = useState<"one" | "grid">("one");
  const [activeId, setActiveId] = useState<string | null>(() => firstAngle(angles));
  // The angle actually on screen: trails activeId until that video has a frame.
  const [shownId, setShownId] = useState<string | null>(() => firstAngle(angles));
  const [playing, setPlaying] = useState(false);
  const [songT, setSongT] = useState(take?.songIn ?? 0);
  // What you hear: the master bounce, the raw mix of the take being shown,
  // or the shown phone's own microphone.
  const [hear, setHear] = useState<"master" | "take" | "phone">("master");
  const phoneAudio = hear === "phone";
  const takeAudioRef = useRef<HTMLAudioElement>(null);
  const takeSeek = useRef(0);
  const [ready, setReady] = useState(false);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const on = () => setWide(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  const audioRef = useRef<HTMLAudioElement>(null);
  const videos = useRef(new Map<string, HTMLVideoElement>());
  const lastSeek = useRef(new Map<string, number>());
  // How late the master is actually heard (speaker / Bluetooth buffering).
  // Video shows instantly, so without this every angle looks early on
  // AirPods. Measured by the browser where it can (outputLatency).
  const latency = useRef(0);
  const audioCtx = useRef<AudioContext | null>(null);
  // A by-ear correction on top (ms, + = picture later), kept on this device.
  const [nudgeMs, setNudgeMs] = useState(0);
  const nudge = useRef(0);
  nudge.current = nudgeMs / 1000;
  useEffect(() => {
    const v = Number(localStorage.getItem("ls-multicam-nudge-ms"));
    if (isFinite(v) && v !== 0) setNudgeMs(v);
  }, []);
  const changeNudge = (d: number) =>
    setNudgeMs((n) => {
      const v = Math.max(-500, Math.min(500, n + d));
      localStorage.setItem("ls-multicam-nudge-ms", String(v));
      return v;
    });
  const state = useRef({ angles, mode, activeId, playing, phoneAudio, hear });
  state.current = { angles, mode, activeId, playing, phoneAudio, hear };

  // New take: the phone that's rolling first, and jump to where the take
  // starts on the bounce.
  useEffect(() => {
    const first = firstAngle(angles);
    setActiveId(first);
    setShownId(first);
    const a = audioRef.current;
    if (a && take && (a.currentTime < take.songIn || a.currentTime > take.songOut)) {
      a.currentTime = take.songIn;
      setSongT(take.songIn);
    }
    const url = new URL(window.location.href);
    if (takeKey) url.searchParams.set("take", takeKey);
    window.history.replaceState(null, "", url);
  }, [takeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // The sync loop.
  useEffect(() => {
    let raf = 0;
    let lastUi = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const audio = audioRef.current;
      if (!audio) return;
      const s = state.current;
      // When playing, picture follows what's being heard, not what's decoded.
      const st = audio.currentTime - (s.playing && !s.phoneAudio ? latency.current + nudge.current : 0);
      if (now - lastUi > 100) {
        lastUi = now;
        setSongT(st);
      }
      // The take mix follows the shown angle: take_t = clip_t + takeOffset.
      const ta = takeAudioRef.current;
      const act = s.angles.find((x) => x.id === s.activeId);
      if (ta) {
        const want = s.hear === "take" && s.playing && act?.takeMixUrl && act.takeOffset != null;
        if (!want) {
          if (!ta.paused) ta.pause();
        } else {
          const tt = audio.currentTime - act!.offset + act!.takeOffset!;
          if (ta.paused) {
            if (now - takeSeek.current > 1500) {
              ta.currentTime = Math.max(0, tt + 0.05);
              takeSeek.current = now;
              ta.play().catch(() => {});
            }
          } else if (!ta.seeking) {
            const d = ta.currentTime - tt;
            if (Math.abs(d) > 0.15 && now - takeSeek.current > SEEK_COOLDOWN_MS) {
              ta.currentTime = Math.max(0, tt + 0.05);
              takeSeek.current = now;
            } else {
              // Two audio clocks both report coarse currentTime, so keep a
              // wide dead band and a gentle rate: music warbles at 4%.
              const r = Math.abs(d) < 0.03 ? 1 : Math.min(1.02, Math.max(0.98, 1 - d / 2));
              if (Math.abs(ta.playbackRate - r) > 0.003) ta.playbackRate = r;
            }
          }
        }
      }
      for (const a of s.angles) {
        const v = videos.current.get(a.id);
        if (!v) continue;
        const target = st - a.offset;
        const live = isLive(a, st);
        const wanted = s.mode === "grid" || a.id === s.activeId;
        v.muted = !(s.phoneAudio && a.id === s.activeId && s.mode === "one");
        if (!live || !wanted || !s.playing) {
          if (!v.paused) v.pause();
          // Paused or scrubbed: keep a visible angle on the right frame.
          if (live && wanted && !v.seeking && Math.abs(v.currentTime - target) > 0.08) {
            v.currentTime = target;
          }
          // Allow an immediate start when play resumes.
          lastSeek.current.delete(a.id);
          continue;
        }
        if (v.paused) {
          // Start it once, then let the seek + play finish; re-issuing them
          // every frame would restart the seek forever.
          if (now - (lastSeek.current.get(a.id) ?? 0) < 1500) continue;
          // Land slightly ahead: starting takes a moment.
          v.currentTime = target + 0.1;
          lastSeek.current.set(a.id, now);
          v.play().catch(() => {});
          continue;
        }
        if (v.seeking) continue;
        const diff = v.currentTime - target;
        if (Math.abs(diff) > 0.3) {
          if (now - (lastSeek.current.get(a.id) ?? 0) > SEEK_COOLDOWN_MS) {
            // Land slightly ahead: the seek itself takes a moment.
            v.currentTime = target + 0.08;
            lastSeek.current.set(a.id, now);
          }
        } else {
          const rate = Math.abs(diff) < 0.025 ? 1 : Math.min(1.08, Math.max(0.92, 1 - diff));
          if (Math.abs(v.playbackRate - rate) > 0.005) v.playbackRate = rate;
        }
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // The master keeps running as the clock; it's only muted.
  useEffect(() => {
    if (audioRef.current) audioRef.current.muted = hear !== "master";
  }, [hear]);

  // Swap what's on screen once the newly picked angle has a frame.
  useEffect(() => {
    if (!activeId || activeId === shownId) return;
    const v = videos.current.get(activeId);
    if (!v) return;
    const a = angles.find((x) => x.id === activeId);
    const st = audioRef.current?.currentTime ?? 0;
    if (!a || !isLive(a, st)) {
      setShownId(activeId);
      return;
    }
    let done = false;
    const show = () => {
      if (done || v.seeking || v.readyState < 2) return;
      done = true;
      setShownId(activeId);
    };
    v.addEventListener("seeked", show);
    v.addEventListener("playing", show);
    v.addEventListener("timeupdate", show);
    const fallback = setTimeout(() => { done = true; setShownId(activeId); }, 1200);
    return () => {
      v.removeEventListener("seeked", show);
      v.removeEventListener("playing", show);
      v.removeEventListener("timeupdate", show);
      clearTimeout(fallback);
    };
  }, [activeId, shownId, angles]);

  const toggle = useCallback(() => {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) {
      measureLatency();
      if (take && (a.currentTime < take.songIn || a.currentTime >= take.songOut - 0.2)) a.currentTime = take.songIn;
      a.play().catch(() => {});
    } else a.pause();
  }, [take]);

  function measureLatency() {
    try {
      if (!audioCtx.current) {
        const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctx) return;
        audioCtx.current = new Ctx();
      }
      const ctx = audioCtx.current;
      void ctx.resume();
      const read = () => {
        const l = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
        if (isFinite(l) && l >= 0 && l < 0.6) latency.current = l;
      };
      read();
      setTimeout(read, 500);
    } catch {
      /* no Web Audio: assume no extra delay */
    }
  }

  // Re-read the delay now and then (headphones can change mid-song).
  useEffect(() => {
    const h = setInterval(() => {
      const ctx = audioCtx.current;
      if (!ctx) return;
      const l = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
      if (isFinite(l) && l >= 0 && l < 0.6) latency.current = l;
    }, 3000);
    return () => {
      clearInterval(h);
      void audioCtx.current?.close();
    };
  }, []);

  const seek = (t: number) => {
    const a = audioRef.current;
    if (!a) return;
    a.currentTime = t;
    setSongT(t);
  };

  const pick = (id: string) => {
    setActiveId(id);
    setMode("one");
  };

  if (!song.master || !song.master.url) {
    return (
      <Shell title={song.title} id={song.id}>
        <Empty>No master bounce for this song yet.</Empty>
      </Shell>
    );
  }
  if (!take) {
    return (
      <Shell title={song.title} id={song.id}>
        <Empty>No phone videos are synced to this song yet.</Empty>
      </Shell>
    );
  }

  const span = Math.max(0.1, take.songOut - take.songIn);
  const pct = (t: number) => `${Math.min(100, Math.max(0, ((t - take.songIn) / span) * 100))}%`;
  const active = angles.find((a) => a.id === activeId) ?? null;
  const activeLive = active ? isLive(active, songT) : false;
  const liveCount = angles.filter((a) => isLive(a, songT)).length;
  // Grid fills the same stage box: 2 → side by side, 3 → a row of three
  // (portrait phone footage), 4 → 2×2, then rows of three.
  // On a wide screen phone footage (portrait) sits best side by side.
  const n = angles.length;
  const cols = n <= 1 ? 1 : wide ? Math.min(n, 4) : n === 2 || n === 4 ? 2 : 3;
  const rows = Math.max(1, Math.ceil(n / cols));

  return (
    <Shell title={song.title} id={song.id}>
      {/* Raw take mix of the shown angle's pass (private, plays only here) */}
      <audio ref={takeAudioRef} src={active?.takeMixUrl ?? undefined} preload="auto" />
      <audio
        ref={audioRef}
        src={song.master.url}
        preload="auto"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onLoadedMetadata={(e) => {
          setReady(true);
          if (e.currentTarget.currentTime < take.songIn) e.currentTarget.currentTime = take.songIn;
        }}
      />

      {/* Takes */}
      <div className="flex gap-2 overflow-x-auto px-4 pb-3 [scrollbar-width:none] lg:flex-wrap lg:px-6">
        {song.takes.map((t) => (
          <button
            key={t.key}
            onClick={() => setTakeKey(t.key)}
            className={`shrink-0 rounded-full px-3 py-1.5 text-[13px] transition-colors ${
              t.key === takeKey ? "bg-white text-black" : "bg-white/10 text-white/80"
            }`}
          >
            <span suppressHydrationWarning>{takeLabel(t)}</span>
            <span className="ml-1.5 opacity-60">{t.angles.length}</span>
          </button>
        ))}
      </div>

      {/* Wide screens: stage + transport on the left, phones on the right */}
      <div className="lg:flex lg:items-start lg:gap-6 lg:px-6 lg:pb-6">
      <div className="min-w-0 lg:flex-1">
      {/* Stage: one container, two layouts */}
      <div
        className={
          (mode === "one"
            ? "relative h-[56svh] min-h-[300px] w-full bg-black"
            : "grid h-[56svh] min-h-[300px] w-full gap-1 bg-black p-1") +
          " lg:h-[calc(100svh-190px)] lg:overflow-hidden lg:rounded-xl"
        }
        style={mode === "grid" ? { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` } : undefined}
        onClick={mode === "one" ? toggle : undefined}
      >
        {angles.map((a) => {
          const live = isLive(a, songT);
          const onScreen = mode === "grid" || a.id === shownId;
          return (
            <div
              key={a.id}
              className={
                mode === "one"
                  ? `absolute inset-0 transition-opacity duration-150 ${onScreen ? "opacity-100" : "pointer-events-none opacity-0"}`
                  : `relative min-h-0 overflow-hidden rounded-sm ${a.id === activeId ? "ring-2 ring-inset ring-[var(--color-accent)]" : ""}`
              }
              onClick={mode === "grid" ? (e) => { e.stopPropagation(); pick(a.id); } : undefined}
            >
              <video
                ref={(el) => {
                  if (el) videos.current.set(a.id, el);
                  else videos.current.delete(a.id);
                }}
                src={a.url ?? undefined}
                muted
                playsInline
                preload={mode === "grid" || a.id === activeId || angles.length <= 4 ? "auto" : "metadata"}
                className={`h-full w-full ${mode === "one" ? "object-contain" : "object-cover lg:object-contain"} ${live ? "" : "opacity-25"}`}
              />
              {mode === "grid" && (
                <span className="absolute left-1.5 top-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[11px]">
                  {a.phone}
                </span>
              )}
              {mode === "grid" && !live && (
                <span className="absolute inset-0 grid place-items-center text-[11px] text-white/60">not rolling</span>
              )}
            </div>
          );
        })}
        {mode === "one" && active && !activeLive && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center text-center text-sm text-white/70">
            <span>
              {active.phone} isn&apos;t rolling here
              {liveCount > 0 && <><br /><span className="text-white/45">pick another phone below</span></>}
            </span>
          </div>
        )}
        {mode === "one" && !playing && ready && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <span className="grid h-16 w-16 place-items-center rounded-full bg-black/45 backdrop-blur">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="white" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
            </span>
          </div>
        )}
      </div>

      {/* Transport */}
      <div className="flex items-center gap-3 px-4 pt-3 lg:px-0">
        <button
          onClick={toggle}
          aria-label={playing ? "Pause" : "Play"}
          className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white text-black"
        >
          {playing ? (
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>
          ) : (
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
          )}
        </button>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <input
            type="range"
            min={take.songIn}
            max={take.songOut}
            step={0.05}
            value={Math.min(take.songOut, Math.max(take.songIn, songT))}
            onChange={(e) => seek(Number(e.target.value))}
            className="scrubber w-full"
            style={{ "--p": pct(songT) } as React.CSSProperties}
            aria-label="Position in the song"
          />
          {/* Where each phone is rolling during this take */}
          <div className="relative flex flex-col gap-[3px]">
            {angles.map((a) => (
              <div key={a.id} className="relative h-[3px] w-full rounded bg-white/10">
                <div
                  className={`absolute inset-y-0 rounded ${a.id === activeId ? "bg-[var(--color-accent)]" : "bg-white/45"}`}
                  style={{ left: pct(a.songIn), right: `calc(100% - ${pct(a.songOut)})` }}
                />
              </div>
            ))}
          </div>
        </div>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-white/60">{clock(songT)}</span>
      </div>

      </div>

      <aside className="lg:w-[300px] lg:shrink-0">
      {/* Phones */}
      <div className="flex items-center justify-between px-4 pb-2 pt-5 lg:px-0 lg:pt-0">
        <h2 className="text-[11px] font-semibold uppercase tracking-wide text-white/50">
          Phones · {liveCount} rolling
        </h2>
        <div className="flex gap-1 rounded-full bg-white/10 p-0.5 text-[12px]">
          <button
            onClick={() => setMode("one")}
            className={`rounded-full px-3 py-1 ${mode === "one" ? "bg-white text-black" : "text-white/70"}`}
          >
            One
          </button>
          <button
            onClick={() => setMode("grid")}
            className={`rounded-full px-3 py-1 ${mode === "grid" ? "bg-white text-black" : "text-white/70"}`}
          >
            All
          </button>
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2 px-4 lg:grid-cols-2 lg:px-0">
        {angles.map((a) => {
          const live = isLive(a, songT);
          const mid = (a.songIn + a.songOut) / 2 - a.offset;
          return (
            <button
              key={a.id}
              onClick={() => pick(a.id)}
              className={`flex flex-col gap-1 text-left transition-opacity ${live ? "" : "opacity-40"}`}
            >
              <span
                className={`relative block aspect-[4/3] w-full overflow-hidden rounded-lg bg-white/5 ${
                  a.id === activeId ? "ring-2 ring-[var(--color-accent)]" : ""
                }`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`/api/clips/${a.clipId}/thumbnail?t=${Math.max(1, Math.round(mid))}`}
                  alt=""
                  loading="lazy"
                  className="h-full w-full object-cover"
                />
              </span>
              <span className="truncate text-[12px] leading-tight">{a.phone}</span>
              <span className="truncate text-[10px] leading-tight text-white/45">
                {a.filename.replace(/\.[^.]+$/, "")}
                {a.status === "proposed" ? " · likely" : ""}
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-3 px-4 pb-3 pt-6 text-[12px] text-white/50 lg:px-0">
        <span className="min-w-0 truncate">Synced to {song.master.filename ?? "the master"}</span>
        <span className="flex shrink-0 gap-1 rounded-full bg-white/10 p-0.5" role="group" aria-label="What you hear">
          <span className="self-center pl-2 pr-1 text-white/45">Hear</span>
          {(["master", "take", "phone"] as const).map((h) => {
            const off = h === "take" && !(active?.takeMixUrl && active.takeOffset != null);
            return (
              <button
                key={h}
                disabled={off}
                onClick={() => setHear(h)}
                title={off ? "No take audio for this video" : undefined}
                className={`rounded-full px-2.5 py-1 capitalize ${
                  hear === h ? "bg-white text-black" : off ? "text-white/25" : "text-white/75"
                }`}
              >
                {h}
              </button>
            );
          })}
        </span>
      </div>
      {/* By-ear fix if the picture runs ahead of or behind the sound */}
      <div className="flex items-center justify-between gap-3 px-4 pb-10 text-[12px] text-white/50 lg:px-0">
        <span>Picture timing</span>
        <span className="flex items-center gap-1">
          <button onClick={() => changeNudge(-20)} aria-label="Picture earlier"
            className="grid h-7 w-7 place-items-center rounded-full bg-white/10 text-white/80">−</button>
          <span className="w-16 text-center font-mono tabular-nums text-white/80">
            {nudgeMs === 0 ? "0 ms" : `${nudgeMs > 0 ? "+" : ""}${nudgeMs} ms`}
          </span>
          <button onClick={() => changeNudge(20)} aria-label="Picture later"
            className="grid h-7 w-7 place-items-center rounded-full bg-white/10 text-white/80">+</button>
        </span>
      </div>
      </aside>
      </div>
    </Shell>
  );
}

function Shell({ title, id, children }: { title: string; id: string; children: React.ReactNode }) {
  return (
    <main className="dark relative flex min-h-[100svh] flex-col bg-[#0b0b0b] text-white">
      <header className="flex items-center gap-2 px-2 pb-2 pt-[max(env(safe-area-inset-top),0.5rem)]">
        <BackButton
          fallback={`/catalog/${id}`}
          className="grid h-10 w-10 place-items-center rounded-full text-white/80 hover:bg-white/10"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
        </BackButton>
        <div className="min-w-0">
          <h1 className="truncate font-serif text-[26px] leading-tight">{title}</h1>
          <p className="text-[11px] uppercase tracking-wide text-white/45">All angles</p>
        </div>
      </header>
      {children}
    </main>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="px-6 py-16 text-center text-sm text-white/60">{children}</p>;
}
