import type { SupabaseClient } from "@supabase/supabase-js";
import {
  classifyEntry,
  isInsideFolder,
  listChanges,
  normalizeFolder,
  refreshAccessToken,
  rpc,
  skipReason,
} from "./client";

// Pulls new files for one connected Dropbox and hands each new video to the
// Modal `ingest_copy` worker, which streams it to R2, creates the clip, and
// starts the normal transcribe → align → visual chain.
//
// Safe to run concurrently (webhook + periodic poll): items are unique per
// (source, content_hash), and dispatch claims a row with a conditional update.

export const INBOX_PROJECT_NAME = "Inbox";

// Copies stuck in 'copying' this long are assumed lost and re-sent.
const STALE_COPY_MS = 60 * 60 * 1000;

export function ingestModalUrl(): string | null {
  if (process.env.MODAL_INGEST_URL) return process.env.MODAL_INGEST_URL;
  // Every Modal endpoint in this app shares one host pattern
  // (https://<workspace>--lyricsync-<fn>.modal.run), so derive it.
  const t = process.env.MODAL_TRANSCRIBE_URL;
  if (t && t.includes("transcribe-clip")) return t.replace("transcribe-clip", "ingest-copy");
  return null;
}

interface SourceRow {
  id: string;
  owner: string;
  refresh_token: string;
  cursor: string | null;
  retention: "relay" | "keep";
  project_id: string | null;
  enabled: boolean;
  folder_path: string;
}

export interface SyncResult {
  source_id: string;
  new_videos: number;
  skipped: number;
  dispatched: number;
  duplicates_removed?: number;
  error?: string;
}

export async function inboxProjectFor(sb: SupabaseClient, owner: string): Promise<string> {
  const { data: existing } = await sb
    .from("projects")
    .select("id")
    .eq("owner", owner)
    .eq("name", INBOX_PROJECT_NAME)
    .order("created_at")
    .limit(1)
    .maybeSingle();
  if (existing) return existing.id as string;
  const { data, error } = await sb
    .from("projects")
    .insert({ owner, name: INBOX_PROJECT_NAME })
    .select("id")
    .single();
  if (error || !data) throw new Error(`Could not create Inbox project: ${error?.message}`);
  return data.id as string;
}

export async function syncSource(sb: SupabaseClient, sourceId: string): Promise<SyncResult> {
  const result: SyncResult = { source_id: sourceId, new_videos: 0, skipped: 0, dispatched: 0 };
  const { data: source } = await sb
    .from("ingest_sources")
    .select("id, owner, refresh_token, cursor, retention, project_id, enabled, folder_path")
    .eq("id", sourceId)
    .maybeSingle<SourceRow>();
  if (!source || !source.enabled) return result;

  try {
    const accessToken = await refreshAccessToken(source.refresh_token);

    // 1. Record every new file. Cursor is saved only after the rows exist, so
    //    a crash mid-way re-lists rather than losing files.
    const folder = normalizeFolder(source.folder_path);
    const { entries, cursor } = await listChanges(accessToken, source.cursor, folder);
    const rows = entries
      .filter((e) => isInsideFolder(e.path_lower, folder))
      .map((e) => ({ e, kind: classifyEntry(e) }))
      .filter((x) => x.kind !== null)
      .map(({ e, kind }) => ({
        source_id: source.id,
        external_id: e.id!,
        path: e.path_display ?? e.path_lower ?? e.name,
        name: e.name,
        size: e.size ?? null,
        content_hash: e.content_hash!,
        status: kind === "video" ? "pending" : "skipped",
        error: kind === "video" ? null : skipReason(e),
      }));
    if (rows.length) {
      const { data: inserted, error } = await sb
        .from("ingest_items")
        .upsert(rows, { onConflict: "source_id,content_hash", ignoreDuplicates: true })
        .select("status");
      if (error) throw new Error(`Recording files failed: ${error.message}`);
      for (const r of inserted ?? []) {
        if (r.status === "pending") result.new_videos++;
        else result.skipped++;
      }
    }
    await sb.from("ingest_sources").update({ cursor }).eq("id", source.id);

    // Relay: byte-identical re-uploads of a clip we already copied (Dropbox
    // names them "x (1).mov", "x (2).mov") are freed too. Only inside the
    // watched folder, and only when the copy we hold is done.
    if (source.retention === "relay") {
      result.duplicates_removed = await removeDuplicates(sb, source, accessToken, rows, folder);
    }

    // 2. Dispatch pending (and stale in-flight) items to Modal.
    result.dispatched = await dispatchPending(sb, source, accessToken);

    await sb
      .from("ingest_sources")
      .update({ last_sync_at: new Date().toISOString(), last_error: null })
      .eq("id", source.id);
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
    await sb
      .from("ingest_sources")
      .update({ last_sync_at: new Date().toISOString(), last_error: result.error.slice(0, 1000) })
      .eq("id", source.id);
  }
  return result;
}

// Byte-identical copies (Dropbox names re-uploads "x (1).mov", "x (2).mov")
// never become extra clips: the unique (source, content_hash) drops them. In
// relay mode they're also freed from Dropbox — now if the copy we hold is
// done, otherwise remembered on the item and deleted by the worker after its
// verified copy. Only ever inside the watched folder.
async function removeDuplicates(
  sb: SupabaseClient,
  source: SourceRow,
  accessToken: string,
  rows: { external_id: string; path: string; content_hash: string; status: string }[],
  folder: string,
): Promise<number> {
  const videos = rows.filter((r) => r.status === "pending" && isInsideFolder(r.path.toLowerCase(), folder));
  if (!videos.length) return 0;
  const { data: held } = await sb
    .from("ingest_items")
    .select("id, external_id, content_hash, status, duplicate_external_ids")
    .eq("source_id", source.id)
    .in("content_hash", [...new Set(videos.map((v) => v.content_hash))]);
  const byHash = new Map((held ?? []).map((h) => [h.content_hash as string, h]));
  let removed = 0;
  for (const v of videos) {
    const keeper = byHash.get(v.content_hash);
    if (!keeper || keeper.external_id === v.external_id) continue;
    if (keeper.status === "done") {
      try {
        await rpc(accessToken, "files/delete_v2", { path: v.external_id });
        removed++;
      } catch (err) {
        console.warn("[dropbox] duplicate delete failed:", err);
      }
    } else if (keeper.status === "pending" || keeper.status === "copying") {
      const dups = new Set<string>((keeper.duplicate_external_ids as string[]) ?? []);
      if (dups.has(v.external_id)) continue;
      dups.add(v.external_id);
      keeper.duplicate_external_ids = [...dups];
      await sb.from("ingest_items").update({ duplicate_external_ids: [...dups] }).eq("id", keeper.id);
    }
  }
  return removed;
}

async function dispatchPending(
  sb: SupabaseClient,
  source: SourceRow,
  accessToken: string,
): Promise<number> {
  const staleBefore = new Date(Date.now() - STALE_COPY_MS).toISOString();
  const { data: items } = await sb
    .from("ingest_items")
    .select("id, status, updated_at")
    .eq("source_id", source.id)
    .or(`status.eq.pending,and(status.eq.copying,updated_at.lt.${staleBefore})`)
    .order("created_at")
    .limit(50);
  if (!items?.length) return 0;

  const url = ingestModalUrl();
  const secret = process.env.MODAL_WEBHOOK_SECRET;
  if (!url || !secret) throw new Error("MODAL_INGEST_URL / MODAL_WEBHOOK_SECRET not configured");

  const projectId = source.project_id ?? (await inboxProjectFor(sb, source.owner));

  let sent = 0;
  for (const item of items) {
    // Claim: only one sync run sends a given item.
    const { data: claimed } = await sb
      .from("ingest_items")
      .update({ status: "copying", updated_at: new Date().toISOString(), error: null })
      .eq("id", item.id)
      .eq("status", item.status)
      .eq("updated_at", item.updated_at)
      .select("id");
    if (!claimed?.length) continue;

    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-webhook-secret": secret },
        body: JSON.stringify({
          item_id: item.id,
          project_id: projectId,
          access_token: accessToken,
          retention: source.retention,
          folder: normalizeFolder(source.folder_path),
        }),
      });
      if (!res.ok) throw new Error(`Modal ingest returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
      sent++;
    } catch (err) {
      await sb
        .from("ingest_items")
        .update({
          status: "pending",
          error: err instanceof Error ? err.message : String(err),
          updated_at: new Date().toISOString(),
        })
        .eq("id", item.id);
    }
  }
  return sent;
}

export async function syncAll(sb: SupabaseClient): Promise<SyncResult[]> {
  const { data: sources } = await sb.from("ingest_sources").select("id").eq("enabled", true);
  const out: SyncResult[] = [];
  for (const s of sources ?? []) out.push(await syncSource(sb, s.id as string));
  return out;
}

export async function syncAccounts(sb: SupabaseClient, accountIds: string[]): Promise<SyncResult[]> {
  if (!accountIds.length) return [];
  const { data: sources } = await sb
    .from("ingest_sources")
    .select("id")
    .eq("provider", "dropbox")
    .eq("enabled", true)
    .in("account_id", accountIds);
  const out: SyncResult[] = [];
  for (const s of sources ?? []) out.push(await syncSource(sb, s.id as string));
  return out;
}
