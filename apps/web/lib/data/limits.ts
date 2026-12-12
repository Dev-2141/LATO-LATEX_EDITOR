import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export const DEFAULT_LIMITS = { maxProjects: 200, buildsPerHour: 120 };

/** The signed-in person's quotas (set by an admin in the Control room). */
export async function myLimits(supabase: SupabaseClient) {
  const { data } = await supabase.rpc("my_limits");
  const row = (Array.isArray(data) ? data[0] : data) as { max_projects?: number; builds_per_hour?: number } | null;
  return {
    maxProjects: row?.max_projects ?? DEFAULT_LIMITS.maxProjects,
    buildsPerHour: row?.builds_per_hour ?? DEFAULT_LIMITS.buildsPerHour,
  };
}

/**
 * Null when the person may create another project, else a message. The
 * database enforces the same cap (error 54000) whatever creates the project.
 */
export async function projectLimitProblem(supabase: SupabaseClient, userId: string): Promise<string | null> {
  const [{ maxProjects }, { count }] = await Promise.all([
    myLimits(supabase),
    supabase.from("projects").select("id", { count: "exact", head: true }).eq("owner_id", userId).is("deleted_at", null),
  ]);
  return (count ?? 0) >= maxProjects ? limitMessage(maxProjects) : null;
}

export const limitMessage = (max: number) =>
  max === 0 ? "Your account can't create projects. Ask the admin." : `You've reached your limit of ${max} projects. Empty the bin or ask the admin for more.`;
