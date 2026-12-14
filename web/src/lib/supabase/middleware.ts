import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isAllowedUser } from "@/lib/auth/access";
import { sessionUser } from "@/lib/auth/claims";

export async function updateSession(request: NextRequest) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;

  const path = request.nextUrl.pathname;
  const isAuthRoute = path === "/login" || path.startsWith("/auth");

  // API routes authenticate themselves (cookie session OR API key) via
  // resolveAuth in each handler. A bearer-token request carries no session
  // cookie, so middleware must not gate /api — otherwise it would redirect to
  // /login before the handler runs.
  if (path.startsWith("/api/")) {
    return NextResponse.next({ request });
  }

  // Fail open if env vars aren't configured yet (fresh deploy without secrets).
  if (!supabaseUrl || !supabaseAnonKey) {
    return NextResponse.next({ request });
  }

  try {
    let supabaseResponse = NextResponse.next({ request });

    const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    });

    // Do not run code between createServerClient and this call — it refreshes
    // the session cookie and must be the first auth call. Verified locally
    // (lib/auth/claims.ts), no Auth server round trip.
    const user = await sessionUser(supabase);

    // Auth routes are always reachable so a blocked user can re-authenticate.
    if (isAuthRoute) {
      if (user && path === "/login" && (await isAllowedUser(supabase, user.email))) {
        const url = request.nextUrl.clone();
        url.pathname = "/";
        return NextResponse.redirect(url);
      }
      return supabaseResponse;
    }

    if (!user) {
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      return NextResponse.redirect(url);
    }

    // Operator emails and library members only (see lib/auth/access.ts).
    if (!(await isAllowedUser(supabase, user.email))) {
      return new NextResponse("Forbidden", { status: 403 });
    }

    return supabaseResponse;
  } catch {
    // Auth routes must never be redirected — that's what caused the loop.
    if (isAuthRoute) return NextResponse.next({ request });
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }
}
