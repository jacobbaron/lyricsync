"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

interface Source {
  id: string;
  account_email: string | null;
  account_name: string | null;
  retention: "relay" | "keep";
  project_id: string | null;
  enabled: boolean;
  folder_path: string;
  last_sync_at: string | null;
  last_error: string | null;
}

interface Item {
  id: string;
  name: string;
  size: number | null;
  status: string;
  clip_id: string | null;
  error: string | null;
  deleted_from_source: boolean;
  created_at: string;
  clip: { project_id: string } | null;
}

function fmtSize(n: number | null): string {
  if (!n) return "";
  if (n > 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  return `${(n / 1e6).toFixed(1)} MB`;
}

const STATUS_LABEL: Record<string, string> = {
  pending: "Waiting",
  copying: "Copying",
  done: "Added",
  skipped: "Skipped",
  error: "Failed",
};

export function DropboxSettings({
  configured,
  projects,
}: {
  configured: boolean;
  projects: { id: string; name: string }[];
}) {
  const [source, setSource] = useState<Source | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [folderDraft, setFolderDraft] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/integrations/dropbox/source", { cache: "no-store" });
    const data = await res.json();
    setSource(data.connected ? data.source : null);
    setItems(data.items ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  async function patch(fields: Partial<Source>) {
    setBusy(true);
    const res = await fetch("/api/integrations/dropbox/source", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fields),
    });
    setBusy(false);
    if (!res.ok) setMsg((await res.json()).error ?? "Save failed");
    await load();
  }

  async function checkNow() {
    setBusy(true);
    setMsg(null);
    const res = await fetch("/api/integrations/dropbox/poll", { method: "POST" });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    const r = data.results?.[0];
    setMsg(r?.error ? `Check failed: ${r.error}` : r ? `Found ${r.new_videos} new video(s).` : "Checked.");
    await load();
  }

  async function disconnect() {
    if (!confirm("Disconnect Dropbox? Clips already copied stay in LyricSync.")) return;
    setBusy(true);
    await fetch("/api/integrations/dropbox/source", { method: "DELETE" });
    setBusy(false);
    await load();
  }

  if (loading) return <p className="text-sm text-zinc-500">Loading…</p>;

  if (!source) {
    return configured ? (
      <a
        href="/api/integrations/dropbox/connect"
        className="self-start rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
      >
        Connect Dropbox
      </a>
    ) : (
      <p className="text-sm text-amber-600">
        Waiting on server setup: add DROPBOX_APP_KEY and DROPBOX_APP_SECRET in Vercel.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="text-sm">
        Connected as <span className="font-medium">{source.account_name ?? source.account_email}</span>
        {source.account_email && source.account_name && (
          <span className="text-zinc-500"> ({source.account_email})</span>
        )}
        <div className="text-xs text-zinc-500 mt-1">
          {source.last_sync_at
            ? `Last checked ${new Date(source.last_sync_at).toLocaleString()}`
            : "Not checked yet"}
          {source.last_error && <span className="text-red-600"> · {source.last_error}</span>}
        </div>
      </div>

      <form
        className="flex flex-col gap-1 text-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          if (folderDraft === null) return;
          await patch({ folder_path: folderDraft });
          setFolderDraft(null);
        }}
      >
        <span className="font-medium">Subfolder to watch (/ = all of Apps/LyricSync)</span>
        <div className="flex gap-2">
          <input
            className="flex-1 rounded-md border border-zinc-300 dark:border-zinc-700 bg-transparent px-2 py-1.5"
            value={folderDraft ?? (source.folder_path || "/")}
            onChange={(e) => setFolderDraft(e.target.value)}
            disabled={busy}
          />
          {folderDraft !== null && (
            <button type="submit" disabled={busy} className="rounded-md border border-zinc-300 dark:border-zinc-700 px-3 py-1.5">
              Save
            </button>
          )}
        </div>
        <span className="text-xs text-zinc-500">
          Only videos in this folder (and its subfolders) are copied, and Relay only ever deletes
          from here.
        </span>
      </form>

      <fieldset className="flex flex-col gap-2 text-sm" disabled={busy}>
        <legend className="font-medium mb-1">After copying a clip</legend>
        <label className="flex gap-2 items-start">
          <input
            type="radio"
            checked={source.retention === "relay"}
            onChange={() => patch({ retention: "relay" })}
          />
          <span>
            <span className="font-medium">Relay</span>: delete it from Dropbox (keeps a free
            plan from filling up)
          </span>
        </label>
        <label className="flex gap-2 items-start">
          <input
            type="radio"
            checked={source.retention === "keep"}
            onChange={() => patch({ retention: "keep" })}
          />
          <span>
            <span className="font-medium">Keep</span>: leave the original in Dropbox
          </span>
        </label>
      </fieldset>

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">New clips go to</span>
        <select
          className="rounded-md border border-zinc-300 dark:border-zinc-700 bg-transparent px-2 py-1.5"
          value={source.project_id ?? ""}
          disabled={busy}
          onChange={(e) => patch({ project_id: e.target.value || null })}
        >
          <option value="">Inbox (created automatically)</option>
          {projects
            .filter((p) => p.name !== "Inbox")
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
        </select>
      </label>

      <div className="flex gap-2">
        <button
          onClick={checkNow}
          disabled={busy}
          className="rounded-md border border-zinc-300 dark:border-zinc-700 px-3 py-1.5 text-sm"
        >
          Check now
        </button>
        <button
          onClick={() => patch({ enabled: !source.enabled })}
          disabled={busy}
          className="rounded-md border border-zinc-300 dark:border-zinc-700 px-3 py-1.5 text-sm"
        >
          {source.enabled ? "Pause" : "Resume"}
        </button>
        <button onClick={disconnect} disabled={busy} className="ml-auto text-sm text-red-600">
          Disconnect
        </button>
      </div>
      {msg && <p className="text-sm text-zinc-600 dark:text-zinc-300">{msg}</p>}

      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-medium">Recent files</h2>
        {items.length === 0 && (
          <p className="text-sm text-zinc-500">Nothing yet. Save a video to the watched folder.</p>
        )}
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800 text-sm">
          {items.map((it) => (
            <li key={it.id} className="py-2 flex justify-between gap-3">
              <span className="truncate">
                {it.name} <span className="text-zinc-500 text-xs">{fmtSize(it.size)}</span>
                {it.error && it.status !== "skipped" && (
                  <span className="block text-xs text-red-600">{it.error}</span>
                )}
              </span>
              <span className="shrink-0 text-xs text-zinc-500">
                {STATUS_LABEL[it.status] ?? it.status}
                {it.deleted_from_source && " · removed from Dropbox"}
                {it.clip?.project_id && (
                  <Link className="ml-1 underline" href={`/projects/${it.clip.project_id}`}>
                    open
                  </Link>
                )}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
