"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { type FormState, text } from "@/lib/form-state";
import { projectNameSchema, uuidSchema } from "@/lib/validation";
import { allowAttempt } from "@/lib/security/rate-limit";
import { TEMPLATES } from "@/lib/templates/catalog.generated";
import { limitMessage, myLimits, projectLimitProblem } from "@/lib/data/limits";

export async function createProject(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const raw = text(form, "name", 300);
  const name = projectNameSchema.safeParse(raw);
  if (!name.success) return { values: { name: raw }, fieldErrors: { name: name.error.issues[0]?.message } };

  if (!(await allowAttempt([{ key: `project:create:${user.id}`, max: 30, windowSeconds: 60 * 60 }]))) {
    return { values: { name: raw }, error: "You're creating projects very quickly. Please wait a little." };
  }

  const limited = await projectLimitProblem(supabase, user.id);
  if (limited) return { values: { name: raw }, error: limited };

  // The template is either a built-in one or one of the user's own projects
  // marked as a template. owner_id always comes from the session.
  const choice = text(form, "template", 80) || "blank";
  let error: { code?: string } | null = null;
  if (choice.startsWith("mine:")) {
    const source = uuidSchema.safeParse(choice.slice(5));
    if (!source.success) return { values: { name: raw }, error: "Choose a template." };
    ({ error } = await supabase.rpc("copy_project", { p_source: source.data, p_name: name.data }));
  } else {
    const tpl = TEMPLATES.find((t) => t.id === choice);
    if (!tpl) return { values: { name: raw }, error: "Choose a template." };
    ({ error } = await supabase.rpc("create_project_from_files", {
      p_name: name.data,
      p_engine: tpl.engine,
      p_main: tpl.main,
      p_files: tpl.files,
    }));
  }
  if (error?.code === "54000") return { values: { name: raw }, error: limitMessage((await myLimits(supabase)).maxProjects) };
  if (error) {
    console.error("[projects] create failed", error.code);
    return { values: { name: raw }, error: "Couldn't create the project. Please try again." };
  }
  revalidatePath("/projects");
  return { success: `“${name.data}” is ready.` };
}

/** Marks a project as one of your templates (or stops it being one). */
export async function setTemplate(form: FormData) {
  const { supabase } = await requireUser();
  const id = uuidSchema.safeParse(text(form, "id", 64));
  if (!id.success) return;
  const on = text(form, "on", 5) === "true";
  const { error } = await supabase.from("projects").update({ is_template: on }).eq("id", id.data);
  if (error) console.error("[projects] template toggle failed", error.code);
  revalidatePath("/projects");
}

/** Makes a full copy of a project you can read, files and images included. */
export async function copyProject(form: FormData) {
  const { supabase, user } = await requireUser();
  const id = uuidSchema.safeParse(text(form, "id", 64));
  if (!id.success) return;
  if (!(await allowAttempt([{ key: `project:create:${user.id}`, max: 30, windowSeconds: 60 * 60 }]))) return;
  const { data: src } = await supabase.from("projects").select("name").eq("id", id.data).maybeSingle();
  if (!src) return;
  const name = `${src.name} (copy)`.slice(0, 120);
  const { error } = await supabase.rpc("copy_project", { p_source: id.data, p_name: name });
  if (error) console.error("[projects] copy failed", error.code);
  revalidatePath("/projects");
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
