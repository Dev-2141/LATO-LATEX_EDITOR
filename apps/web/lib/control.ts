import "server-only";
import type { SupabaseClient, User } from "@supabase/supabase-js";

/** Marked as an admin in Supabase Auth (app_metadata can't be set by the user). */
export const isAdminAccount = (user: User) => (user.app_metadata as { lato_role?: string } | undefined)?.lato_role === "admin";

/**
 * "open": admin with a 2-step session. "needs-2fa": an admin account whose
 * session isn't 2-step. "closed": everyone else. The database decides.
 */
export async function controlAccess(supabase: SupabaseClient, user: User): Promise<"open" | "needs-2fa" | "closed"> {
  if (!isAdminAccount(user)) return "closed";
  const { data, error } = await supabase.rpc("control_access");
  if (error) return "closed";
  return data === true ? "open" : "needs-2fa";
}

export type Overview = {
  people: number;
  new_7d: number;
  active_24h: number;
  suspended: number;
  projects: number;
  binned: number;
  text_bytes: number;
  blob_bytes: number;
  builds_24h: number;
  failed_24h: number;
  busy_24h: number;
  median_ms_24h: number;
  p95_ms_24h: number;
  builds_by_hour: { hour: string; builds: number; failed: number }[];
  heavy_builders: { user_id: string; email: string; builds: number }[];
};

export type Person = {
  id: string;
  email: string;
  display_name: string;
  created_at: string;
  last_sign_in_at: string | null;
  suspended_until: string | null;
  is_admin: boolean;
  has_2fa: boolean;
  projects: number;
  storage_bytes: number;
  builds_24h: number;
  max_projects: number;
  builds_per_hour: number;
  note: string;
  total: number;
};

export type AuditRow = {
  id: number;
  created_at: string;
  user_id: string;
  email: string | null;
  action: string;
  detail: Record<string, unknown>;
  ip: string | null;
  target_email: string | null;
};

/** Forge's queue, straight from the compile service (internal network). */
export async function forgeHealth(): Promise<{ up: boolean; busy?: boolean; waiting?: number; ms?: number }> {
  const url = process.env.FORGE_URL;
  if (!url) return { up: false };
  const t = Date.now();
  try {
    const res = await fetch(new URL("/health", url), { cache: "no-store", signal: AbortSignal.timeout(3000) });
    if (!res.ok) return { up: false };
    const j = (await res.json()) as { busy?: boolean; waiting?: number };
    return { up: true, busy: Boolean(j.busy), waiting: Number(j.waiting ?? 0), ms: Date.now() - t };
  } catch {
    return { up: false };
  }
}

export function bytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
