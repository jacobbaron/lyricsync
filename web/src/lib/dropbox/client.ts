import { createHmac, timingSafeEqual } from "node:crypto";

// Thin Dropbox API v2 client: OAuth (offline / refresh tokens), webhook
// signature check, and list_folder paging. The LyricSync Dropbox app uses
// "App folder" access, so every path is relative to Apps/<app name> and the
// token cannot read anything else in the person's Dropbox.

const AUTHORIZE_URL = "https://www.dropbox.com/oauth2/authorize";
const TOKEN_URL = "https://api.dropboxapi.com/oauth2/token";
const API = "https://api.dropboxapi.com/2";

export const VIDEO_EXTENSIONS = new Set(["mov", "mp4", "m4v", "hevc", "mkv", "webm"]);
// Archives (e.g. a Google Takeout export): the worker unpacks the videos inside.
export const ARCHIVE_EXTENSIONS = new Set(["zip"]);

export function dropboxConfig(): { appKey: string; appSecret: string } | null {
  const appKey = process.env.DROPBOX_APP_KEY;
  const appSecret = process.env.DROPBOX_APP_SECRET;
  if (!appKey || !appSecret) return null;
  return { appKey, appSecret };
}

export function requireDropboxConfig(): { appKey: string; appSecret: string } {
  const cfg = dropboxConfig();
  if (!cfg) {
    throw new Error(
      "Dropbox is not configured: set DROPBOX_APP_KEY and DROPBOX_APP_SECRET in Vercel.",
    );
  }
  return cfg;
}

export function redirectUri(origin: string): string {
  return `${origin.replace(/\/$/, "")}/api/integrations/dropbox/callback`;
}

export function authorizeUrl(appKey: string, redirect: string, state: string): string {
  const u = new URL(AUTHORIZE_URL);
  u.searchParams.set("client_id", appKey);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("token_access_type", "offline");
  u.searchParams.set("redirect_uri", redirect);
  u.searchParams.set("state", state);
  return u.toString();
}

function basicAuth(appKey: string, appSecret: string): string {
  return "Basic " + Buffer.from(`${appKey}:${appSecret}`).toString("base64");
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  account_id?: string;
  expires_in?: number;
}

async function tokenRequest(form: Record<string, string>): Promise<TokenResponse> {
  const { appKey, appSecret } = requireDropboxConfig();
  // Dropbox can 429 / 5xx transiently — notably on a first sign-in while it
  // creates the app folder ("fs_mount_transition"). Back off and retry.
  let res: Response;
  let text: string;
  let attempt = 0;
  for (;;) {
    res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: basicAuth(appKey, appSecret),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(form).toString(),
    });
    text = await res.text();
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= 4) break;
    const retryAfter = Number(res.headers.get("retry-after"));
    const waitMs = retryAfter > 0 ? Math.min(retryAfter, 10) * 1000 : 500 * 2 ** attempt;
    await new Promise((r) => setTimeout(r, waitMs));
    attempt++;
  }
  if (!res.ok) throw new Error(`Dropbox token request failed (${res.status}): ${text.slice(0, 300)}`);
  return JSON.parse(text) as TokenResponse;
}

export function exchangeCode(code: string, redirect: string): Promise<TokenResponse> {
  return tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirect });
}

export async function refreshAccessToken(refreshToken: string): Promise<string> {
  const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });
  return t.access_token;
}

export async function rpc<T>(accessToken: string, endpoint: string, body: unknown): Promise<T> {
  const res = await fetch(`${API}/${endpoint}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: body === null ? "null" : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Dropbox ${endpoint} failed (${res.status}): ${text.slice(0, 300)}`);
  return JSON.parse(text) as T;
}

export interface DropboxAccount {
  account_id: string;
  email?: string;
  name?: { display_name?: string };
}

export function getCurrentAccount(accessToken: string): Promise<DropboxAccount> {
  return rpc<DropboxAccount>(accessToken, "users/get_current_account", null);
}

export interface DropboxEntry {
  ".tag": "file" | "folder" | "deleted";
  id?: string;
  name: string;
  path_lower?: string;
  path_display?: string;
  size?: number;
  content_hash?: string;
}

interface ListFolderResult {
  entries: DropboxEntry[];
  cursor: string;
  has_more: boolean;
}

// Every change since `cursor` (or the whole app folder when cursor is null).
// Returns the entries and the cursor to store for next time.
export async function listChanges(
  accessToken: string,
  cursor: string | null,
  folder = "",
): Promise<{ entries: DropboxEntry[]; cursor: string }> {
  const entries: DropboxEntry[] = [];
  let page: ListFolderResult;
  try {
    page = cursor
      ? await rpc<ListFolderResult>(accessToken, "files/list_folder/continue", { cursor })
      : await rpc<ListFolderResult>(accessToken, "files/list_folder", {
          path: folder,
          recursive: true,
          include_deleted: false,
        });
  } catch (err) {
    // An expired/reset cursor (409 reset) → start over; dedupe on content_hash
    // makes a full re-list safe.
    if (cursor && err instanceof Error && /\(409\)/.test(err.message) && /reset/.test(err.message)) {
      return listChanges(accessToken, null, folder);
    }
    throw err;
  }
  entries.push(...page.entries);
  while (page.has_more) {
    page = await rpc<ListFolderResult>(accessToken, "files/list_folder/continue", {
      cursor: page.cursor,
    });
    entries.push(...page.entries);
  }
  return { entries, cursor: page.cursor };
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

export type EntryDecision = "video" | "skip";

// Blackmagic Camera's "Record Proxy" writes a low-res copy of every clip into a
// "Proxy" folder next to the original. LyricSync keeps only the original.
export function isProxyPath(pathLower: string | undefined): boolean {
  return !!pathLower && /(^|\/)proxy\//i.test(pathLower);
}

export function skipReason(e: DropboxEntry): string {
  if (isProxyPath(e.path_lower)) return "camera proxy (low-res copy)";
  if (!e.size || e.size <= 0) return "empty file";
  return "not a video or zip file";
}

// Which files become clips. Only video files; everything else (photos, docs,
// partial uploads with no hash) is recorded as skipped so the log explains it.
export function classifyEntry(e: DropboxEntry): EntryDecision | null {
  if (e[".tag"] !== "file") return null;
  if (!e.id || !e.content_hash) return null;
  if (!e.size || e.size <= 0) return "skip";
  if (e.name.startsWith(".")) return "skip";
  if (isProxyPath(e.path_lower)) return "skip";
  const ext = extensionOf(e.name);
  return VIDEO_EXTENSIONS.has(ext) || ARCHIVE_EXTENSIONS.has(ext) ? "video" : "skip";
}

// Dropbox signs webhook bodies with HMAC-SHA256 keyed by the app secret.
export function verifyWebhookSignature(
  body: string,
  signature: string | null,
  appSecret: string,
): boolean {
  if (!signature) return false;
  const expected = createHmac("sha256", appSecret).update(body).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature.trim(), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

// OAuth state: "<nonce>.<hmac(nonce + email)>" so the callback can be tied to
// the signed-in person without server-side storage. The nonce is also set as a
// cookie to stop a login-CSRF replay.
export function signState(nonce: string, email: string, secret: string): string {
  const mac = createHmac("sha256", secret).update(`${nonce}:${email}`).digest("hex").slice(0, 32);
  return `${nonce}.${mac}`;
}

export function checkState(state: string, cookieNonce: string | undefined, email: string, secret: string): boolean {
  const [nonce] = state.split(".");
  if (!nonce || !cookieNonce || nonce !== cookieNonce) return false;
  const expected = signState(nonce, email, secret);
  const a = Buffer.from(expected);
  const b = Buffer.from(state);
  return a.length === b.length && timingSafeEqual(a, b);
}

// "/LyricSync/" → "/lyricsync"; "" / "/" → "" (root). Dropbox paths are
// case-insensitive, and list_folder wants "" for the root.
export function normalizeFolder(folder: string | null | undefined): string {
  const f = (folder ?? "").trim().replace(/\/+$/, "");
  if (!f) return "";
  return (f.startsWith("/") ? f : `/${f}`).toLowerCase();
}

// True when `path` is inside `folder` (both compared case-insensitively).
export function isInsideFolder(path: string | undefined, folder: string): boolean {
  if (!path) return false;
  const f = normalizeFolder(folder);
  if (!f) return true;
  const p = path.toLowerCase();
  return p.startsWith(`${f}/`);
}
