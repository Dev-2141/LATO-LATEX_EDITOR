"use server";

import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { allowAttempt } from "@/lib/security/rate-limit";

const MAX_BYTES = 2 * 1024 * 1024;

const saveInput = z.object({
  fileId: z.uuid(),
  content: z.string().max(MAX_BYTES),
  baseVersion: z.number().int().positive(),
});

export type SaveResult =
  | { ok: true; version: number }
  | { ok: false; conflict: true }
  | { ok: false; conflict?: false; error: string };

/**
 * Saves a file only if nobody else saved it since `baseVersion`, so two
 * tabs or two people can never silently overwrite each other.
 */
export async function saveFile(input: { fileId: string; content: string; baseVersion: number }): Promise<SaveResult> {
  const parsed = saveInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "That file is too large to save (2 MB limit)." };
  if (new TextEncoder().encode(parsed.data.content).length > MAX_BYTES) {
    return { ok: false, error: "That file is too large to save (2 MB limit)." };
  }
  const { supabase, user } = await requireUser();
  if (!(await allowAttempt([{ key: `save:user:${user.id}`, max: 240, windowSeconds: 60 }]))) {
    return { ok: false, error: "Saving too often. Retrying shortly." };
  }
  const { data, error } = await supabase.rpc("save_file", {
    p_file: parsed.data.fileId,
    p_content: parsed.data.content,
    p_base_version: parsed.data.baseVersion,
  });
  if (error) {
    console.error("[save] failed", error.code);
    return { ok: false, error: error.code === "42501" ? "You can't edit this file." : "Couldn't save. Retrying…" };
  }
  if (data === null) return { ok: false, conflict: true };
  return { ok: true, version: data as number };
}

/** Latest saved copy of a file (used after a save conflict). */
export async function loadFile(fileId: string) {
  const id = z.uuid().safeParse(fileId);
  if (!id.success) return null;
  const { supabase } = await requireUser();
  const { data } = await supabase.from("project_files").select("content, version").eq("id", id.data).maybeSingle();
  return data;
}

const engineInput = z.object({ projectId: z.uuid(), engine: z.enum(["pdflatex", "xelatex", "lualatex"]) });

export async function setEngine(input: { projectId: string; engine: string }) {
  const parsed = engineInput.safeParse(input);
  if (!parsed.success) return { ok: false };
  const { supabase } = await requireUser();
  const { error } = await supabase.from("projects").update({ engine: parsed.data.engine }).eq("id", parsed.data.projectId);
  return { ok: !error };
}
