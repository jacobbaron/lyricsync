"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { videoMimeType } from "@/lib/library/share";

// Sending clips to the phone: the iOS share sheet (Save Video, Instagram Edits,
// AirDrop…) via navigator.share({files}), or plain downloads where a browser
// can't share files.
//
// Safari only lets navigator.share() run inside a user gesture, and a fetch
// inside the tap handler uses that gesture up. So sharing is two steps:
// "Prepare" downloads the files into memory (with progress), then "Share"
// calls navigator.share() synchronously. When the download is quick enough
// that the gesture is still live, we try sharing straight away and only fall
// back to the second tap if the browser refuses.

// Above this, holding the files in memory risks Safari reloading the tab on an
// iPhone. Long takes (a 15-min 4K clip is ~1.8 GB) go out as downloads instead.
export const MAX_SHARE_BYTES = 1.2 * 1024 * 1024 * 1024;

export class TooBigError extends Error {
  constructor(public bytes: number) {
    super("too big");
    this.name = "TooBigError";
  }
}

export interface ClipRef {
  id: string;
  filename: string | null;
}

export type ShareState =
  | { phase: "idle" }
  | { phase: "preparing"; index: number; count: number; loaded: number; total: number | null; doneBytes: number }
  | { phase: "ready"; bytes: number }
  | { phase: "sharing" }
  | { phase: "shared" }
  | { phase: "too_big"; bytes: number }
  | { phase: "error"; message: string };

/** True when this browser can hand video files to the OS share sheet. */
export function canShareFiles(): boolean {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function" || typeof navigator.canShare !== "function") {
    return false;
  }
  try {
    return navigator.canShare({ files: [new File([new Uint8Array(1)], "probe.mp4", { type: "video/mp4" })] });
  } catch {
    return false;
  }
}

async function fetchClipFile(
  clip: ClipRef,
  signal: AbortSignal,
  budget: number,
  onProgress: (loaded: number, total: number | null) => void,
): Promise<File> {
  const res = await fetch(`/api/clips/${clip.id}/download?stream=1`, { signal });
  if (!res.ok || !res.body) {
    let msg = `HTTP ${res.status}`;
    try {
      msg = (await res.json()).error ?? msg;
    } catch {}
    throw new Error(`${clip.filename ?? "clip"}: ${msg}`);
  }
  const total = Number(res.headers.get("Content-Length")) || null;
  if (total != null && total > budget) {
    void res.body.cancel();
    throw new TooBigError(total);
  }
  // Name from Content-Disposition (has the right extension), else the filename.
  const cd = res.headers.get("Content-Disposition") ?? "";
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  const name = star ? decodeURIComponent(star[1]) : clip.filename ?? `${clip.id}.mp4`;

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  onProgress(0, total);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress(loaded, total);
  }
  const type = videoMimeType(name, res.headers.get("Content-Type"));
  return new File(chunks as BlobPart[], name, { type });
}

export function useClipShare(clips: ClipRef[]) {
  const [state, setState] = useState<ShareState>({ phase: "idle" });
  const [shareable, setShareable] = useState(false);
  const files = useRef<Map<string, File>>(new Map());
  const abort = useRef<AbortController | null>(null);

  useEffect(() => setShareable(canShareFiles()), []);

  const key = clips.map((c) => c.id).join(",");
  // Selection changed: drop the ready/shared state (keep cached files, so
  // re-adding a clip doesn't re-download it) and stop an in-flight prepare.
  useEffect(() => {
    abort.current?.abort();
    abort.current = null;
    const keep = new Set(key.split(","));
    for (const id of [...files.current.keys()]) if (!keep.has(id)) files.current.delete(id);
    setState({ phase: "idle" });
  }, [key]);

  useEffect(() => () => abort.current?.abort(), []);

  const doShare = useCallback(async (list: File[], auto: boolean) => {
    setState({ phase: "sharing" });
    try {
      if (!navigator.canShare({ files: list })) throw new Error("This browser can't share these files.");
      // iOS: pass only `files`; adding title/text/url makes file sharing fail.
      await navigator.share({ files: list });
      setState({ phase: "shared" });
    } catch (e) {
      const err = e as Error;
      const bytes = list.reduce((n, f) => n + f.size, 0);
      if (err.name === "AbortError") setState({ phase: "ready", bytes });
      // The tap's gesture expired while downloading: wait for a second tap.
      else if (auto && err.name === "NotAllowedError") setState({ phase: "ready", bytes });
      else setState({ phase: "error", message: err.message || String(err) });
    }
  }, []);

  /** First tap: download (if needed), then try to open the share sheet. */
  const prepare = useCallback(async () => {
    if (!clips.length) return;
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    let doneBytes = 0;
    try {
      for (let i = 0; i < clips.length; i++) {
        const c = clips[i];
        let f = files.current.get(c.id);
        if (!f) {
          f = await fetchClipFile(c, ac.signal, MAX_SHARE_BYTES - doneBytes, (loaded, total) =>
            setState({ phase: "preparing", index: i, count: clips.length, loaded, total, doneBytes }),
          );
          files.current.set(c.id, f);
        }
        doneBytes += f.size;
      }
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
      if (e instanceof TooBigError) {
        setState({ phase: "too_big", bytes: doneBytes + e.bytes });
        return;
      }
      setState({ phase: "error", message: (e as Error).message || String(e) });
      return;
    }
    if (ac.signal.aborted) return;
    const list = clips.map((c) => files.current.get(c.id)!);
    await doShare(list, true);
  }, [clips, doShare]);

  /** Second tap: the files are in memory, so share() runs inside the gesture. */
  const share = useCallback(() => {
    const list = clips.map((c) => files.current.get(c.id)).filter((f): f is File => !!f);
    if (list.length !== clips.length) return void prepare();
    void doShare(list, false);
  }, [clips, doShare, prepare]);

  const cancel = useCallback(() => {
    abort.current?.abort();
    abort.current = null;
    setState({ phase: "idle" });
  }, []);

  /** Fallback for browsers that can't share files: one download per clip. */
  const download = useCallback(() => {
    clips.forEach((c, i) => {
      // Staggered so the browser doesn't drop all but the first.
      setTimeout(() => {
        const a = document.createElement("a");
        a.href = `/api/clips/${c.id}/download`;
        a.download = c.filename ?? "";
        a.rel = "noopener";
        document.body.appendChild(a);
        a.click();
        a.remove();
      }, i * 600);
    });
  }, [clips]);

  return { state, shareable, prepare, share, cancel, download };
}
