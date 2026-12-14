export const dynamic = "force-dynamic";

import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/PageHeader";
import { sessionUser } from "@/lib/auth/claims";

const ROWS = [
  { href: "/settings/dropbox", title: "Dropbox", body: "Where your phone videos come in from." },
  { href: "/settings/keys", title: "API keys", body: "Keys for scripts and Claude." },
];

export default async function SettingsPage() {
  const supabase = await createClient();
  const user = await sessionUser(supabase);

  return (
    <main className="flex flex-col min-h-full">
      <PageHeader back="/" title="Settings" subtitle={user?.email ?? undefined} />
      <div className="flex flex-col gap-2 px-4 pt-4 pb-8 max-w-lg mx-auto w-full">
        {ROWS.map((r) => (
          <Link
            key={r.href}
            href={r.href}
            className="flex min-h-16 items-center justify-between gap-3 rounded-2xl bg-mist px-4 py-3 transition-transform active:scale-[0.99]"
          >
            <span className="flex flex-col">
              <span className="text-[15px] font-semibold">{r.title}</span>
              <span className="text-[13px] text-muted">{r.body}</span>
            </span>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="text-muted"><path d="m9 18 6-6-6-6" /></svg>
          </Link>
        ))}
        <form action="/auth/signout" method="post" className="pt-4">
          <button type="submit" className="min-h-11 w-full rounded-full border border-line text-sm font-medium">
            Sign out
          </button>
        </form>
      </div>
    </main>
  );
}
