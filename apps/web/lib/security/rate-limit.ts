import "server-only";
import { createIsolatedClient } from "@/lib/supabase/server";
import { isProduction, rateLimitSecret } from "@/lib/env";

export type Limit = { key: string; max: number; windowSeconds: number };

/**
 * Counts one attempt against each limit. Returns false if any limit is
 * exceeded. Fails closed in production: if the limiter can't be reached,
 * the attempt is refused rather than allowed through unchecked.
 */
export async function allowAttempt(limits: Limit[]): Promise<boolean> {
  const secret = rateLimitSecret();
  if (!secret) {
    if (isProduction) console.error("[rate-limit] RATE_LIMIT_SECRET is not set; refusing");
    return !isProduction;
  }
  const supabase = createIsolatedClient();
  let allowed = true;
  for (const limit of limits) {
    const { data, error } = await supabase.rpc("rate_limit_hit", {
      p_secret: secret,
      p_key: limit.key.slice(0, 200),
      p_max: limit.max,
      p_window_seconds: limit.windowSeconds,
    });
    if (error) {
      console.error("[rate-limit] check failed", error.code);
      return false;
    }
    if (data === false) allowed = false;
  }
  return allowed;
}
