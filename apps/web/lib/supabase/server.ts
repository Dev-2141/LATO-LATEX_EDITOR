import "server-only";
import { createServerClient } from "@supabase/ssr";
import { createClient as createPlainClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { supabaseConfig } from "@/lib/env";
import { sessionCookieOptions } from "./cookie-options";

/**
 * Supabase client bound to the signed-in user's cookies. Use it in Server
 * Components, Server Actions and Route Handlers. Every query it makes runs
 * as that user, so Row Level Security applies.
 */
export async function createClient() {
  const cookieStore = await cookies();
  const { url, key } = supabaseConfig();

  return createServerClient(url, key, {
    cookieOptions: sessionCookieOptions,
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Called from a Server Component, where cookies are read-only.
          // The proxy refreshes the session on every request, so this is safe.
        }
      },
    },
  });
}

/**
 * A throwaway client with no cookies and no stored session. Used only to
 * check a password (for example before changing it) without touching the
 * user's real session.
 */
export function createIsolatedClient() {
  const { url, key } = supabaseConfig();
  return createPlainClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
