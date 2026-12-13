// Helpers for sending library clips to a phone (Save Video / Instagram Edits)
// via the Web Share API, with a plain download as the fallback. Pure functions,
// safe to import from both route handlers and client components.

const MIME_BY_EXT: Record<string, string> = {
  mov: "video/quicktime",
  qt: "video/quicktime",
  mp4: "video/mp4",
  m4v: "video/x-m4v",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  "3gp": "video/3gpp",
};

function extOf(name: string | null | undefined): string | null {
  const m = /\.([A-Za-z0-9]{2,4})$/.exec(name ?? "");
  return m ? m[1].toLowerCase() : null;
}

/** The name a shared/downloaded clip is saved as: its original filename, with
 * the stored object's extension added if the filename has none (the iOS share
 * sheet uses the extension to decide whether "Save Video" applies). */
export function clipDownloadName(filename: string | null, r2Key: string): string {
  const base = (filename ?? "").split(/[\\/]/).pop()?.trim() || r2Key.split("/").pop() || "clip";
  if (extOf(base)) return base;
  const ext = extOf(r2Key) ?? "mp4";
  return `${base}.${ext}`;
}

/** A video MIME type for the file. Prefers the extension, because R2 objects
 * uploaded without a type come back as application/octet-stream, which the
 * share sheet won't offer to save as a video. */
export function videoMimeType(name: string, stored?: string | null): string {
  const byExt = MIME_BY_EXT[extOf(name) ?? ""];
  if (byExt) return byExt;
  if (stored && stored.startsWith("video/")) return stored;
  return "video/mp4";
}

export function fmtBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
