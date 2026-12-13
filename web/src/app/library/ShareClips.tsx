"use client";

import { fmtBytes } from "@/lib/library/share";
import { useClipShare, type ClipRef, type ShareState } from "./useClipShare";

function ShareIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <path d="M12 3v12M7 8l5-5 5 5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" strokeLinecap="round" />
    </svg>
  );
}

function progressText(s: Extract<ShareState, { phase: "preparing" }>): string {
  const of = s.count > 1 ? ` ${s.index + 1} of ${s.count}` : "";
  const amt = s.total ? `${fmtBytes(s.loaded)} / ${fmtBytes(s.total)}` : fmtBytes(s.loaded);
  return `Loading${of} · ${amt}`;
}

function progressFrac(s: Extract<ShareState, { phase: "preparing" }>): number {
  const one = s.total ? Math.min(1, s.loaded / s.total) : 0;
  return (s.index + one) / s.count;
}

/** The Share / Download control for a set of clips. `compact` is the one-clip
 * version in the player popup. */
export function ShareClips({ clips, compact = false }: { clips: ClipRef[]; compact?: boolean }) {
  const { state, shareable, prepare, share, cancel, download } = useClipShare(clips);
  const n = clips.length;
  const noun = n === 1 ? "clip" : `${n} clips`;

  if (!shareable) {
    return (
      <div className="flex flex-col gap-1">
        <button
          type="button"
          onClick={download}
          disabled={!n}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-zinc-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40 dark:bg-white dark:text-zinc-900"
        >
          <ShareIcon />
          Download {noun}
        </button>
        {!compact && (
          <p className="text-[11px] text-zinc-500">On your iPhone, this button opens the share sheet (Save Video, Edits).</p>
        )}
      </div>
    );
  }

  const busy = state.phase === "preparing" || state.phase === "sharing";
  const label =
    state.phase === "preparing"
      ? progressText(state)
      : state.phase === "sharing"
        ? "Opening share sheet…"
        : state.phase === "ready"
          ? `Share ${noun} (${fmtBytes(state.bytes)})`
          : state.phase === "shared"
            ? "Shared ✓ · share again"
            : `Share ${noun}`;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={state.phase === "ready" || state.phase === "shared" ? share : prepare}
          disabled={!n || busy}
          className={`relative flex-1 overflow-hidden inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-default ${
            state.phase === "ready" ? "bg-blue-600 ring-4 ring-blue-300 dark:ring-blue-800" : "bg-blue-600"
          } ${!n ? "opacity-40" : ""}`}
        >
          {state.phase === "preparing" && (
            <span
              className="absolute inset-y-0 left-0 bg-blue-400/50 transition-[width]"
              style={{ width: `${progressFrac(state) * 100}%` }}
              aria-hidden
            />
          )}
          <span className="relative inline-flex items-center gap-2 tabular-nums">
            <ShareIcon />
            {label}
          </span>
        </button>
        {state.phase === "preparing" && (
          <button type="button" onClick={cancel} className="text-xs text-zinc-500 underline">
            Cancel
          </button>
        )}
      </div>
      {state.phase === "ready" && (
        <p className="text-[11px] text-zinc-500">Ready. Tap again to open the share sheet.</p>
      )}
      {state.phase === "too_big" && (
        <p className="text-xs text-amber-700 dark:text-amber-300">
          That’s {fmtBytes(state.bytes)}+, too big to share from the browser.{" "}
          <button type="button" onClick={download} className="underline font-medium">
            Download instead
          </button>{" "}
          (saves to Files), or pick fewer or shorter clips.
        </p>
      )}
      {state.phase === "error" && <p className="text-xs text-red-600">{state.message}</p>}
      {!compact && state.phase === "idle" && (
        <p className="text-[11px] text-zinc-500">Pick “Save Video” to put them in Photos, or Edits if it’s listed.</p>
      )}
    </div>
  );
}
