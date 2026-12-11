import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

/**
 * The verified signed-in user for this request, or a redirect to sign in.
 * Uses getUser(), which asks Supabase Auth to confirm the session is still
 * valid (a revoked session fails here even if its token hasn't expired).
 * Also enforces 2-step sign-in when the account has it turned on.
 */
export const requireUser = cache(async (allowPendingMfa: boolean = false) => {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) redirect("/sign-in");

  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  const mfaPending = aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2";
  if (mfaPending && !allowPendingMfa) redirect("/two-step");

  return { supabase, user: data.user, mfaPending };
});
