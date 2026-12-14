export const dynamic = "force-dynamic";

import { createClient } from "@/lib/supabase/server";
import { dropboxConfig } from "@/lib/dropbox/client";
import { DropboxSettings } from "./DropboxSettings";
import { PageHeader } from "@/components/PageHeader";

const ERRORS: Record<string, string> = {
  not_configured:
    "Dropbox isn't set up on the server yet: DROPBOX_APP_KEY and DROPBOX_APP_SECRET are missing in Vercel.",
  denied: "Dropbox access was cancelled.",
  bad_state: "The sign-in link expired or didn't match. Try Connect again.",
  exchange_failed: "Dropbox didn't accept the sign-in. Check the redirect URI in the Dropbox app settings.",
  account_in_use: "That Dropbox account is already connected by someone else.",
};


export default async function DropboxSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; connected?: string }>;
}) {
  const sp = await searchParams;
  const supabase = await createClient();
  const { data: projects } = await supabase
    .from("projects")
    .select("id, name")
    .order("created_at", { ascending: false });

  return (
    <main className="flex flex-col min-h-full">
      <PageHeader back="/settings" title="Dropbox" />
      <div className="flex flex-col gap-4 px-4 py-6 max-w-lg mx-auto w-full">
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Videos you save to <span className="font-medium">Apps/LyricSync</span> in your
          Dropbox are copied into LyricSync and processed automatically. LyricSync can only
          see that one folder. Camera proxies (a Proxy folder) and repeat uploads of the
          same clip are ignored.
        </p>
        {sp.error && (
          <p className="text-sm text-red-600">{ERRORS[sp.error] ?? `Error: ${sp.error}`}</p>
        )}
        {sp.connected && <p className="text-sm text-green-600">Dropbox connected.</p>}
        <DropboxSettings
          configured={dropboxConfig() !== null}
          projects={(projects ?? []) as { id: string; name: string }[]}
        />
      </div>
    </main>
  );
}
