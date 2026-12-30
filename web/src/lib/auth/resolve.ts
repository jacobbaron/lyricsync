import type { SupabaseClient } from "@supabase/supabase-js";
import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { createTokenClient } from "@/lib/supabase/token";
import { hashApiKey, isApiKey, mintUserJwt } from "./apiKey";
import { sessionUser } from "./claims";
import { setUsageCaller } from "@/lib/usage/context";

export interface ResolvedAuth {
  supabase: SupabaseClient;
  ownerEmail: string;
}

// Resolves the caller's identity from either an API key (Authorization: Bearer
// lsk_...) or a browser session cookie, and returns an RLS-scoped Supabase
// client plus the owner email. Returns null when the request is unauthenticated.
//
// Both paths yield a client whose queries are scoped to the owner by RLS, so
// route handlers don't need to filter by owner themselves.
export async function resolveAuth(
  request: Request,
): Promise<ResolvedAuth | null> {
  const header = request.headers.get("authorization") ?? "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";

  if (bearer && isApiKey(bearer)) {
    const service = createServiceClient();
    const { data: key } = await service
      .from("api_keys")
      .select("id, owner, owner_id, revoked_at")
      .eq("key_hash", hashApiKey(bearer))
      .maybeSingle();

    if (!key || key.revoked_at) return null;

    setUsageCaller({ kind: "api_key", email: key.owner, apiKeyId: key.id });

    // Best-effort last-used timestamp, written after the response. (A bare
    // `void service.from(...).update(...)` never sends anything: supabase-js
    // query builders only run when awaited, so last_used_at stayed null.)
    const stamp = async () => {
      const { error } = await service
        .from("api_keys")
        .update({ last_used_at: new Date().toISOString() })
        .eq("id", key.id);
      if (error) console.warn("[auth] last_used_at update failed:", error.message);
    };
    try {
      after(stamp);
    } catch {
      await stamp().catch(() => {});
    }

    const jwt = mintUserJwt({ email: key.owner, sub: key.owner_id });
    return { supabase: createTokenClient(jwt), ownerEmail: key.owner };
  }

  const supabase = await createClient();
  const user = await sessionUser(supabase);
  if (!user?.email) return null;

  setUsageCaller({ kind: "browser", email: user.email });
  return { supabase, ownerEmail: user.email };
}
