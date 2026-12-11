import type { NextRequest } from "next/server";

/**
 * CSRF guard for Route Handlers that change state or run work: the request
 * must come from a page on this same site. (Server Actions get this check
 * from Next.js automatically; Route Handlers don't.)
 */
export function isSameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
