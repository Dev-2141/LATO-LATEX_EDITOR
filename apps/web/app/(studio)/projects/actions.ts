"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { type FormState, text } from "@/lib/form-state";
import { projectNameSchema, uuidSchema } from "@/lib/validation";
import { allowAttempt } from "@/lib/security/rate-limit";

const MAX_PROJECTS = 200;

export async function createProject(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const raw = text(form, "name", 300);
  const name = projectNameSchema.safeParse(raw);
  if (!name.success) return { values: { name: raw }, fieldErrors: { name: name.error.issues[0]?.message } };

  if (!(await allowAttempt([{ key: `project:create:${user.id}`, max: 30, windowSeconds: 60 * 60 }]))) {
    return { values: { name: raw }, error: "You're creating projects very quickly. Please wait a little." };
  }

  const { count } = await supabase
    .from("projects")
    .select("id", { count: "exact", head: true })
    .eq("owner_id", user.id);
  if ((count ?? 0) >= MAX_PROJECTS) {
    return { values: { name: raw }, error: `You've reached the limit of ${MAX_PROJECTS} projects.` };
  }

  // owner_id is filled in by the database from the session, never from the form.
  const { error } = await supabase.from("projects").insert({ name: name.data });
  if (error) {
    console.error("[projects] create failed", error.code);
    return { values: { name: raw }, error: "Couldn't create the project. Please try again." };
  }
  revalidatePath("/projects");
  return { success: `“${name.data}” is ready.` };
}

async function setBinned(form: FormData, binned: boolean) {
  const { supabase } = await requireUser();
  const id = uuidSchema.safeParse(text(form, "id", 64));
  if (!id.success) return;
  // RLS only lets the owner change a project; others match zero rows.
  const { error } = await supabase
    .from("projects")
    .update({ deleted_at: binned ? new Date().toISOString() : null })
    .eq("id", id.data);
  if (error) console.error("[projects] bin/restore failed", error.code);
  revalidatePath("/projects");
}

export async function binProject(form: FormData) {
  await setBinned(form, true);
}

export async function restoreProject(form: FormData) {
  await setBinned(form, false);
}
