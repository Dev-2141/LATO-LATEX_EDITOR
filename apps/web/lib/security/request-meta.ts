import "server-only";
import { headers } from "next/headers";

/**
 * The visitor's IP and browser, for rate limits and the activity log.
 * On Vercel (and behind the Caddy setup planned for self-hosting) the edge
 * overwrites x-real-ip / x-forwarded-for, so clients cannot spoof them.
 */
export async function requestMeta() {
  const h = await headers();
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = (h.get("x-real-ip") ?? forwarded ?? "unknown").slice(0, 64);
  const userAgent = (h.get("user-agent") ?? "").slice(0, 300);
  return { ip, userAgent };
}
