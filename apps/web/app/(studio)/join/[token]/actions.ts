"use server";

import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { acceptInvite } from "@/lib/data/collab";
import { allowAttempt } from "@/lib/security/rate-limit";

const TOKEN = /^[A-Za-z0-9_-]{43,86}$/;

export async function joinProject(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  if (!TOKEN.test(token)) redirect("/projects");
  const { supabase, user } = await requireUser();
  if (!(await allowAttempt([{ key: `join:user:${user.id}`, max: 20, windowSeconds: 600 }]))) {
    redirect(`/join/${token}?error=slow`);
  }
  const { projectId, error } = await acceptInvite(supabase, token);
  if (!projectId) {
    const reason = error?.message?.includes("wrong_account") ? "account" : "invalid";
    redirect(`/join/${token}?error=${reason}`);
  }
  redirect(`/projects/${projectId}`);
}
