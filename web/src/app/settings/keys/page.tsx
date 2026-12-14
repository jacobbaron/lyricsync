export const dynamic = "force-dynamic";

import { createClient } from "@/lib/supabase/server";
import { ApiKeysManager, type ApiKeyRow } from "./ApiKeysManager";

import { PageHeader } from "@/components/PageHeader";

export default async function ApiKeysPage() {
  const supabase = await createClient();
  const { data: keys } = await supabase
    .from("api_keys")
    .select("id, label, key_prefix, created_at, last_used_at")
    .is("revoked_at", null)
    .order("created_at", { ascending: false });

  return (
    <main className="flex flex-col min-h-full">
      <PageHeader back="/settings" title="API keys" />

      <div className="flex flex-col gap-4 px-4 py-6 max-w-lg mx-auto w-full">
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Personal keys for programmatic access (e.g. an MCP server). A key
          carries your identity and can read and edit only your projects. The
          secret is shown once at creation — store it somewhere safe.
        </p>
        <ApiKeysManager initialKeys={(keys ?? []) as ApiKeyRow[]} />
      </div>
    </main>
  );
}
