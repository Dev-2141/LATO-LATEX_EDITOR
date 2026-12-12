"use server";

import { z } from "zod";
import { requireUser } from "@/lib/auth";
import * as files from "@/lib/data/project-files";
import { MAX_TEXT_BYTES, friendlyDbError, kindForPath, pathProblem } from "@/lib/files/kinds";
import { allowAttempt } from "@/lib/security/rate-limit";

const id = z.uuid();

export type SaveResult =
  | { ok: true; version: number }
  | { ok: false; conflict: true }
  | { ok: false; conflict?: false; error: string };

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const fail = (error: string) => ({ ok: false as const, error });

async function mutationAllowed(userId: string) {
  return allowAttempt([{ key: `files:user:${userId}`, max: 120, windowSeconds: 60 }]);
}

/**
 * Saves a file only if nobody else saved it since `baseVersion`, so two
 * tabs or two people can never silently overwrite each other.
 */
export async function saveFile(input: { fileId: string; content: string; baseVersion: number }): Promise<SaveResult> {
  const parsed = z
    .object({ fileId: id, content: z.string().max(MAX_TEXT_BYTES), baseVersion: z.number().int().positive() })
    .safeParse(input);
  if (!parsed.success || new TextEncoder().encode(parsed.data.content).length > MAX_TEXT_BYTES) {
    return { ok: false, error: "That file is too large to save (2 MB limit)." };
  }
  const { supabase, user } = await requireUser();
  if (!(await allowAttempt([{ key: `save:user:${user.id}`, max: 240, windowSeconds: 60 }]))) {
    return { ok: false, error: "Saving too often. Retrying shortly." };
  }
  const { version, error } = await files.saveText(supabase, parsed.data.fileId, parsed.data.content, parsed.data.baseVersion);
  if (error) {
    console.error("[save] failed", error.code);
    return { ok: false, error: error.code === "42501" ? "You can't edit this file." : "Couldn't save. Retrying…" };
  }
  if (version === null) return { ok: false, conflict: true };
  return { ok: true, version };
}

/** Latest saved copy of a text file. */
export async function loadFile(fileId: string) {
  const parsed = id.safeParse(fileId);
  if (!parsed.success) return null;
  const { supabase } = await requireUser();
  const file = await files.loadText(supabase, parsed.data);
  return file ? { content: file.content, version: file.version } : null;
}

/**
 * Text of every source file, for the outline, word count and \ref
 * suggestions. Read with the user's own session, so Row Level Security
 * decides what comes back. Very large projects send only the first 8 MB.
 */
export async function projectTexts(projectId: string) {
  const parsed = id.safeParse(projectId);
  if (!parsed.success) return null;
  const { supabase, user } = await requireUser();
  if (!(await allowAttempt([{ key: `texts:user:${user.id}`, max: 120, windowSeconds: 600 }]))) return null;
  const rows = await files.textContents(supabase, parsed.data);
  if (!rows) return null;
  const out: { id: string; path: string; content: string }[] = [];
  let total = 0;
  for (const r of rows.sort((a, b) => a.path.localeCompare(b.path))) {
    if (!/\.(tex|sty|cls|ltx|bib)$/i.test(r.path)) continue;
    total += r.content.length;
    if (total > 8 * 1024 * 1024) break;
    out.push({ id: r.id, path: r.path, content: r.content });
  }
  return out;
}

export async function listProjectFiles(projectId: string) {
  const parsed = id.safeParse(projectId);
  if (!parsed.success) return null;
  const { supabase } = await requireUser();
  const [list, project] = await Promise.all([files.listFiles(supabase, parsed.data), files.getProject(supabase, parsed.data)]);
  if (!list || !project) return null;
  return { files: list, mainFile: project.mainFile };
}

export async function createFile(input: { projectId: string; path: string }): Promise<Result<{ file: files.FileMeta }>> {
  const projectId = id.safeParse(input.projectId);
  const path = String(input.path ?? "").trim();
  if (!projectId.success) return fail("Project not found.");
  const problem = pathProblem(path);
  if (problem) return fail(problem);
  if (kindForPath(path) !== "text") return fail("Use Upload to add images, PDFs and fonts.");
  const { supabase, user } = await requireUser();
  if (!(await mutationAllowed(user.id))) return fail("Slow down a little, then try again.");
  const starter = path.endsWith(".tex") ? `% ${path}\n\n` : "";
  const { file, error } = await files.createText(supabase, projectId.data, path, starter);
  return file ? { ok: true, file } : fail(friendlyDbError(error, "Couldn't create the file."));
}

export async function renameFile(input: { fileId: string; path: string }): Promise<Result<{ file: files.FileMeta }>> {
  const fileId = id.safeParse(input.fileId);
  const path = String(input.path ?? "").trim();
  if (!fileId.success) return fail("File not found.");
  const problem = pathProblem(path);
  if (problem) return fail(problem);
  const { supabase, user } = await requireUser();
  if (!(await mutationAllowed(user.id))) return fail("Slow down a little, then try again.");
  const current = await files.fileById(supabase, fileId.data);
  if (!current) return fail("File not found.");
  if (kindForPath(path) !== current.kind) return fail("Keep the same kind of file extension when renaming.");
  const { file, error } = await files.renameFile(supabase, fileId.data, path);
  return file ? { ok: true, file } : fail(friendlyDbError(error, "Couldn't rename the file."));
}

export async function renameFolder(input: { projectId: string; from: string; to: string }): Promise<Result<{ count: number }>> {
  const projectId = id.safeParse(input.projectId);
  const from = String(input.from ?? "").trim();
  const to = String(input.to ?? "").trim();
  if (!projectId.success) return fail("Project not found.");
  const problem = pathProblem(to, { folder: true }) ?? pathProblem(from, { folder: true });
  if (problem) return fail(problem);
  if (to === from || to.startsWith(`${from}/`)) return fail("A folder can't move inside itself.");
  const { supabase, user } = await requireUser();
  if (!(await mutationAllowed(user.id))) return fail("Slow down a little, then try again.");
  const { count, error } = await files.renameFolder(supabase, projectId.data, from, to);
  return error ? fail(friendlyDbError(error, "Couldn't rename the folder.")) : { ok: true, count };
}

export async function binFile(fileId: string): Promise<Result> {
  const parsed = id.safeParse(fileId);
  if (!parsed.success) return fail("File not found.");
  const { supabase, user } = await requireUser();
  if (!(await mutationAllowed(user.id))) return fail("Slow down a little, then try again.");
  const { ok, error } = await files.binFile(supabase, parsed.data);
  return ok ? { ok: true } : fail(friendlyDbError(error, "Couldn't delete the file."));
}

export async function binFolder(input: { projectId: string; folder: string }): Promise<Result<{ count: number }>> {
  const projectId = id.safeParse(input.projectId);
  const folder = String(input.folder ?? "").trim();
  if (!projectId.success || pathProblem(folder, { folder: true })) return fail("Folder not found.");
  const { supabase, user } = await requireUser();
  if (!(await mutationAllowed(user.id))) return fail("Slow down a little, then try again.");
  const { count, error } = await files.binFolder(supabase, projectId.data, folder);
  return error ? fail(friendlyDbError(error, "Couldn't delete the folder.")) : { ok: true, count };
}

export async function listBin(projectId: string) {
  const parsed = id.safeParse(projectId);
  if (!parsed.success) return [];
  const { supabase } = await requireUser();
  return files.listBin(supabase, parsed.data);
}

export async function restoreFile(fileId: string): Promise<Result<{ file: files.FileMeta }>> {
  const parsed = id.safeParse(fileId);
  if (!parsed.success) return fail("File not found.");
  const { supabase, user } = await requireUser();
  if (!(await mutationAllowed(user.id))) return fail("Slow down a little, then try again.");
  const { file, error } = await files.restoreFile(supabase, parsed.data);
  if (error?.code === "23505") return fail("Another file now has this name. Rename that one first, then restore.");
  return file ? { ok: true, file } : fail(friendlyDbError(error, "Couldn't restore the file."));
}

export async function setMainFile(input: { projectId: string; path: string }): Promise<Result> {
  const projectId = id.safeParse(input.projectId);
  const path = String(input.path ?? "");
  if (!projectId.success || !path.endsWith(".tex") || pathProblem(path)) return fail("Choose a .tex file.");
  const { supabase } = await requireUser();
  const { ok, error } = await files.setMainFile(supabase, projectId.data, path);
  return ok ? { ok: true } : fail(friendlyDbError(error, "Only the owner can change the main file."));
}

export async function setEngine(input: { projectId: string; engine: string }) {
  const parsed = z.object({ projectId: id, engine: z.enum(["pdflatex", "xelatex", "lualatex"]) }).safeParse(input);
  if (!parsed.success) return { ok: false };
  const { supabase } = await requireUser();
  const { ok } = await files.setEngine(supabase, parsed.data.projectId, parsed.data.engine);
  return { ok };
}

/**
 * Adds a reference from the reference builder to the end of a .bib file,
 * creating the file if it doesn't exist yet. Uses the same version check as
 * typing, so an edit someone else just saved is never lost: on a clash it
 * reads the file again and appends to the newer copy.
 */
export async function appendToBib(input: { projectId: string; path: string; entry: string }): Promise<
  Result<{ file: files.FileMeta; content: string; version: number; created: boolean }>
> {
  const parsed = z
    .object({ projectId: id, path: z.string().trim().min(5).max(300), entry: z.string().min(10).max(MAX_TEXT_BYTES) })
    .safeParse(input);
  if (!parsed.success || !parsed.data.path.toLowerCase().endsWith(".bib") || !parsed.data.entry.trimStart().startsWith("@")) {
    return fail("That reference couldn't be added.");
  }
  const { projectId, path, entry } = parsed.data;
  const problem = pathProblem(path);
  if (problem) return fail(problem);
  const { supabase, user } = await requireUser();
  if (!(await mutationAllowed(user.id))) return fail("Slow down a little, then try again.");

  let lastVersion = -1;
  for (let attempt = 0; attempt < 3; attempt++) {
    const list = await files.listFiles(supabase, projectId);
    if (!list) return fail("Project not found.");
    const meta = list.find((f) => f.path === path);
    if (!meta) {
      const content = `% References for this project, in BibTeX form.\n\n${entry}`;
      const { file, error } = await files.createText(supabase, projectId, path, content);
      if (!file) {
        if (error?.code === "23505") continue; // created by someone else a moment ago
        return fail(friendlyDbError(error, "Couldn't create the references file."));
      }
      return { ok: true, file, content, version: file.version, created: true };
    }
    if (meta.kind !== "text") return fail("That file isn't a text file.");
    const current = await files.loadText(supabase, meta.id);
    if (!current) return fail("Couldn't open the references file.");
    const sep = current.content === "" || current.content.endsWith("\n\n") ? "" : current.content.endsWith("\n") ? "\n" : "\n\n";
    const content = current.content + sep + entry;
    if (new TextEncoder().encode(content).length > MAX_TEXT_BYTES) return fail("The references file is full (2 MB limit).");
    const { version, error } = await files.saveText(supabase, meta.id, content, current.version);
    if (error) return fail(error.code === "42501" ? "You can't edit this project." : "Couldn't save the reference.");
    if (version === null) {
      // Same version twice and still refused: not a clash, the user can't write here.
      if (lastVersion === current.version) return fail("You can't edit this project.");
      lastVersion = current.version;
      continue;
    }
    return { ok: true, file: { ...meta, version, size: new TextEncoder().encode(content).length }, content, version, created: false };
  }
  return fail("The references file is being edited by someone else. Try again in a moment.");
}
