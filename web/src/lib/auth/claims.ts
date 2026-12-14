import type { SupabaseClient } from "@supabase/supabase-js";

// The signed-in user from the session cookie, verified locally.
//
// supabase.auth.getUser() asks the Supabase Auth server on every call (a
// network round trip on every page load and API request, twice per page with
// the middleware). This project signs session tokens with an asymmetric key
// (ES256), so getClaims() can verify the token's signature in-process against
// the cached public key (JWKS) instead: same trust, no round trip. It also
// refreshes an expired session first, like getUser().
export async function sessionUser(
  supabase: SupabaseClient,
): Promise<{ id: string; email: string | null } | null> {
  const { data, error } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (error || !claims?.sub) return null;
  return { id: claims.sub, email: typeof claims.email === "string" ? claims.email : null };
}
