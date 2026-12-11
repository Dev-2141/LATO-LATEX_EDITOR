import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { sessionCookieOptions } from "./cookie-options";

/** Paths a signed-out visitor may open. Everything else needs a session. */
const PUBLIC_PATHS = [
  "/",
  "/sign-in",
  "/sign-up",
  "/forgot-password",
  "/check-email",
  "/auth/confirm",
  "/auth/error",
];

/** Paths a signed-in user is bounced away from. */
const SIGNED_OUT_ONLY = ["/sign-in", "/sign-up", "/forgot-password", "/check-email"];

function matches(pathname: string, list: string[]) {
  return list.some((p) => pathname === p || (p !== "/" && pathname.startsWith(`${p}/`)));
}

/**
 * Refreshes the Supabase session on every request and keeps signed-out
 * visitors out of private pages. Called from the root proxy.ts.
 *
 * `requestHeaders` lets the caller pass extra request headers (the CSP nonce)
 * through to the page render.
 */
export async function updateSession(request: NextRequest, requestHeaders: Headers) {
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.SUPABASE_PUBLISHABLE_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
    process.env.SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  let response = NextResponse.next({ request: { headers: requestHeaders } });

  if (!url || !key) {
    // Fail closed: without auth config nothing private is reachable.
    if (!matches(request.nextUrl.pathname, PUBLIC_PATHS)) {
      return NextResponse.redirect(new URL("/sign-in", request.url));
    }
    return response;
  }

  const supabase = createServerClient(url, key, {
    cookieOptions: sessionCookieOptions,
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request: { headers: requestHeaders } });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
        // Stop CDNs from caching a response that carries a fresh session.
        for (const [h, v] of Object.entries(headers ?? {})) response.headers.set(h, v);
      },
    },
  });

  // Do not put code between createServerClient and getClaims(): it is what
  // refreshes an expired session. getClaims() also verifies the token.
  const { data } = await supabase.auth.getClaims();
  const signedIn = Boolean(data?.claims?.sub);
  const { pathname, search } = request.nextUrl;

  if (!signedIn && pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  }

  if (!signedIn && !matches(pathname, PUBLIC_PATHS)) {
    const target = new URL("/sign-in", request.url);
    target.searchParams.set("next", `${pathname}${search}`);
    return redirectWithCookies(target, response);
  }

  if (signedIn && (pathname === "/" || matches(pathname, SIGNED_OUT_ONLY))) {
    return redirectWithCookies(new URL("/projects", request.url), response);
  }

  return response;
}

/** Redirect while keeping any refreshed session cookies. */
function redirectWithCookies(target: URL, from: NextResponse) {
  const redirect = NextResponse.redirect(target);
  for (const cookie of from.cookies.getAll()) redirect.cookies.set(cookie);
  const cacheControl = from.headers.get("cache-control");
  if (cacheControl) redirect.headers.set("cache-control", cacheControl);
  return redirect;
}
