import type { SupabaseClient } from "@supabase/supabase-js";

// Who may use the web app with a browser session.
//
// Access is granted to:
//   1. the operator email(s) in ALLOWED_EMAIL (comma-separated), and
//   2. anyone who is a member of at least one library (library_members).
//
// So adding someone to a library (POST /api/library/members) is what lets them
// sign in; there is no second allowlist to keep in sync. Data visibility is
// still enforced by RLS per library.
export function operatorEmails(): string[] {
  return (process.env.ALLOWED_EMAIL ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export async function isAllowedUser(
  supabase: SupabaseClient,
  email: string | null | undefined,
): Promise<boolean> {
  const normalized = (email ?? "").trim().toLowerCase();
  if (!normalized) return false;
  if (operatorEmails().includes(normalized)) return true;

  // RLS lets a member read the library_members rows of libraries they belong
  // to, so this only finds rows for the signed-in user's own memberships.
  const { data, error } = await supabase
    .from("library_members")
    .select("library_id")
    .eq("email", normalized)
    .limit(1);
  if (error) return false;
  return (data?.length ?? 0) > 0;
}
