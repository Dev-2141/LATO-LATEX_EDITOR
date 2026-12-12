import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requestMeta } from "@/lib/security/request-meta";

export type ActivityAction =
  | "signed_up"
  | "signed_in"
  | "signed_out"
  | "signed_out_everywhere"
  | "password_changed"
  | "password_reset"
  | "mfa_enabled"
  | "mfa_removed"
  | "mfa_verified"
  | "profile_updated"
  | "data_exported"
  | "project_downloaded"
  | "project_imported"
  | "git_pushed"
  | "git_pulled";

/** Writes to the signed-in user's own activity log. Never throws. */
export async function logActivity(
  supabase: SupabaseClient,
  action: ActivityAction,
  detail: Record<string, string | number | boolean> = {},
) {
  try {
    const { ip, userAgent } = await requestMeta();
    const { error } = await supabase.rpc("log_activity", {
      p_action: action,
      p_detail: detail,
      p_ip: ip,
      p_user_agent: userAgent,
    });
    if (error) console.error("[activity] log failed", error.code);
  } catch (err) {
    console.error("[activity] log failed", err instanceof Error ? err.name : "unknown");
  }
}

export const ACTIVITY_LABELS: Record<string, string> = {
  signed_up: "Account created",
  signed_in: "Signed in",
  signed_out: "Signed out",
  signed_out_everywhere: "Signed out of other devices",
  password_changed: "Password changed",
  password_reset: "Password reset by email",
  mfa_enabled: "2-step sign-in turned on",
  mfa_removed: "2-step sign-in turned off",
  mfa_verified: "2-step code accepted",
  profile_updated: "Profile updated",
  data_exported: "Data downloaded",
  project_created: "Project created",
  project_renamed: "Project renamed",
  project_binned: "Project moved to bin",
  project_restored: "Project restored",
  project_downloaded: "Project downloaded as .zip",
  project_imported: "Project imported from .zip",
  git_pushed: "Pushed to Git",
  git_pulled: "Pulled from Git",
  member_added: "Shared a project",
  member_role_changed: "Changed someone's role",
  member_removed: "Removed someone from a project",
  admin_limits_changed: "Admin: changed quotas",
  admin_suspended: "Admin: suspended an account",
  admin_unsuspended: "Admin: lifted a suspension",
};
