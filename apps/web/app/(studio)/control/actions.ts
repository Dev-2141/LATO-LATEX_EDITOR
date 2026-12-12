"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { allowAttempt } from "@/lib/security/rate-limit";
import { uuidSchema } from "@/lib/validation";

// Every action is checked again by the database (admins with 2-step only),
// and every change lands in the audit log.

const back = (q: string, notice: string) =>
  redirect(`/control/people?${new URLSearchParams({ ...(q ? { q } : {}), notice }).toString()}`);

async function guard() {
  const { supabase, user } = await requireUser();
  if (!(await allowAttempt([{ key: `control:${user.id}`, max: 120, windowSeconds: 10 * 60 }]))) return null;
  return supabase;
}

const limitsSchema = z.object({
  id: uuidSchema,
  max_projects: z.coerce.number().int().min(0).max(10000),
  builds_per_hour: z.coerce.number().int().min(0).max(3600),
  note: z.string().max(200),
});

export async function setLimits(form: FormData) {
  const q = String(form.get("q") ?? "").slice(0, 100);
  const parsed = limitsSchema.safeParse({
    id: form.get("id"),
    max_projects: form.get("max_projects"),
    builds_per_hour: form.get("builds_per_hour"),
    note: String(form.get("note") ?? "").trim(),
  });
  if (!parsed.success) back(q, "limits-invalid");
  const supabase = await guard();
  if (!supabase) back(q, "slow-down");
  const { error } = await supabase!.rpc("admin_set_limits", {
    p_user: parsed.data!.id,
    p_max_projects: parsed.data!.max_projects,
    p_builds_per_hour: parsed.data!.builds_per_hour,
    p_note: parsed.data!.note,
  });
  revalidatePath("/control", "layout");
  back(q, error ? "failed" : "limits-saved");
}

export async function suspendPerson(form: FormData) {
  const q = String(form.get("q") ?? "").slice(0, 100);
  const id = uuidSchema.safeParse(form.get("id"));
  const days = z.coerce.number().int().min(1).max(3650).safeParse(form.get("days"));
  if (!id.success || !days.success) back(q, "failed");
  const supabase = await guard();
  if (!supabase) back(q, "slow-down");
  const { error } = await supabase!.rpc("admin_suspend", {
    p_user: id.data,
    p_days: days.data,
    p_reason: String(form.get("reason") ?? "").trim().slice(0, 200),
  });
  revalidatePath("/control", "layout");
  back(q, error ? (error.code === "42501" ? "admin-protected" : error.code === "22023" ? "not-yourself" : "failed") : "suspended");
}

export async function liftSuspension(form: FormData) {
  const q = String(form.get("q") ?? "").slice(0, 100);
  const id = uuidSchema.safeParse(form.get("id"));
  if (!id.success) back(q, "failed");
  const supabase = await guard();
  if (!supabase) back(q, "slow-down");
  const { error } = await supabase!.rpc("admin_suspend", { p_user: id.data, p_days: null });
  revalidatePath("/control", "layout");
  back(q, error ? "failed" : "lifted");
}
