import "server-only";

/**
 * Server-side configuration. Nothing here is sent to the browser: LATO talks
 * to Supabase only from the server, so the keys never need a NEXT_PUBLIC_ name.
 * The NEXT_PUBLIC_ names are still read as a fallback for older .env files.
 */
function read(...names: string[]): string | undefined {
  for (const name of names) {
    const value = process.env[name];
    if (value && value.trim() !== "") return value.trim();
  }
  return undefined;
}

export function supabaseConfig() {
  const url = read("SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL");
  const key = read(
    "SUPABASE_PUBLISHABLE_KEY",
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    "SUPABASE_ANON_KEY",
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  );
  if (!url || !key) {
    throw new Error(
      "Supabase is not configured. Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY (see .env.example).",
    );
  }
  return { url, key };
}

/** The public base URL used in email links. Never derived from the Host header. */
export function siteUrl(): string {
  const explicit = read("SITE_URL");
  if (explicit) return explicit.replace(/\/+$/, "");
  const vercel = read("VERCEL_PROJECT_PRODUCTION_URL");
  if (vercel) return `https://${vercel}`;
  return "http://localhost:3000";
}

export function rateLimitSecret(): string | undefined {
  return read("RATE_LIMIT_SECRET");
}

export const isProduction = process.env.NODE_ENV === "production";
