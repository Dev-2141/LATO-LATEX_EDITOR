import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { isSameOrigin } from "./same-origin";

export function apiFail(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers: { "cache-control": "no-store" } });
}

/**
 * Checks an API request: same site (for anything that changes data), a
 * valid session, and 2-step sign-in when the account uses it.
 */
export async function apiUser(request: NextRequest, { mutating = true } = {}) {
  if (mutating && !isSameOrigin(request)) return { response: apiFail(403, "Cross-site request refused.") } as const;
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) return { response: apiFail(401, "Please sign in again.") } as const;
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2") {
    return { response: apiFail(403, "2-step sign-in required.") } as const;
  }
  return { supabase, user: data.user } as const;
}
