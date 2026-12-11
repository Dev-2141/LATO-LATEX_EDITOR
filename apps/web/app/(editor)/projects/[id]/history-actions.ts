"use server";

import { z } from "zod";
import { requireUser } from "@/lib/auth";
import * as history from "@/lib/data/history";
import * as files from "@/lib/data/project-files";
import { friendlyDbError } from "@/lib/files/kinds";
import { allowAttempt } from "@/lib/security/rate-limit";

const uuid = z.uuid();
const revisionId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const labelName = z
  .string()
  .transform((s) => s.replace(/\s+/g, " ").trim())
  .pipe(z.string().min(1, "Give the version a name.").max(80, "Keep the name under 80 characters."));

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const fail = (error: string) => ({ ok: false as const, error });
const SLOW = "Slow down a little, then try again.";

async function allowed(userId: string) {
  return allowAttempt([{ key: `history:user:${userId}`, max: 60, windowSeconds: 60 }]);
}

/** Revisions of one file, newest first. */
export async function fileHistory(input: { projectId: string; fileId: string }) {
  const p = uuid.safeParse(input.projectId);
  const f = uuid.safeParse(input.fileId);
  if (!p.success || !f.success) return [];
  const { supabase } = await requireUser();
  return history.listRevisions(supabase, p.data, f.data);
}

/**
 * One revision's text, plus the text it replaced, so the browser can show
 * what changed. Binary revisions carry no text.
 */
export async function revisionDetail(id: number): Promise<
  Result<{ revision: history.Revision; before: string | null; beforePath: string | null }>
> {
  const parsed = revisionId.safeParse(id);
  if (!parsed.success) return fail("Version not found.");
  const { supabase } = await requireUser();
  const revision = await history.getRevision(supabase, parsed.data);
  if (!revision) return fail("Version not found.");
  const prev = await history.previousRevision(supabase, revision.projectId, revision.fileId, revision.id);
  return { ok: true, revision, before: prev?.content ?? null, beforePath: prev?.path ?? null };
}

/** Brings a file back to a revision; returns the file as it now is. */
export async function restoreRevision(id: number): Promise<
  Result<{ file: files.FileMeta; content: string | null; version: number | null }>
> {
  const parsed = revisionId.safeParse(id);
  if (!parsed.success) return fail("Version not found.");
  const { supabase, user } = await requireUser();
  if (!(await allowed(user.id))) return fail(SLOW);
  const { fileId, error } = await history.restoreRevision(supabase, parsed.data);
  if (!fileId) return fail(friendlyDbError(error, "Couldn't restore that version."));
  const file = await files.fileById(supabase, fileId);
  if (!file) return fail("Restored, but couldn't reload the file. Refresh the page.");
  const text = file.kind === "text" ? await files.loadText(supabase, fileId) : null;
  return { ok: true, file, content: text?.content ?? null, version: text?.version ?? null };
}

export async function listLabels(projectId: string) {
  const parsed = uuid.safeParse(projectId);
  if (!parsed.success) return [];
  const { supabase } = await requireUser();
  return history.listLabels(supabase, parsed.data);
}

export async function createLabel(input: { projectId: string; name: string }): Promise<Result<{ labels: history.Label[] }>> {
  const p = uuid.safeParse(input.projectId);
  const name = labelName.safeParse(String(input.name ?? ""));
  if (!p.success) return fail("Project not found.");
  if (!name.success) return fail(name.error.issues[0]?.message ?? "Give the version a name.");
  const { supabase, user } = await requireUser();
  if (!(await allowed(user.id))) return fail(SLOW);
  const { id, error } = await history.createLabel(supabase, p.data, name.data);
  if (!id) return fail(friendlyDbError(error, "Couldn't save the label."));
  return { ok: true, labels: await history.listLabels(supabase, p.data) };
}

export async function renameLabel(input: { labelId: string; name: string }): Promise<Result> {
  const l = uuid.safeParse(input.labelId);
  const name = labelName.safeParse(String(input.name ?? ""));
  if (!l.success) return fail("Label not found.");
  if (!name.success) return fail(name.error.issues[0]?.message ?? "Give the version a name.");
  const { supabase, user } = await requireUser();
  if (!(await allowed(user.id))) return fail(SLOW);
  const { ok, error } = await history.renameLabel(supabase, l.data, name.data);
  return ok ? { ok: true } : fail(friendlyDbError(error, "Couldn't rename the label."));
}

export async function deleteLabel(labelId: string): Promise<Result> {
  const l = uuid.safeParse(labelId);
  if (!l.success) return fail("Label not found.");
  const { supabase, user } = await requireUser();
  if (!(await allowed(user.id))) return fail(SLOW);
  const { ok, error } = await history.deleteLabel(supabase, l.data);
  return ok ? { ok: true } : fail(friendlyDbError(error, "Only the project owner can remove labels."));
}

/** Brings the whole project back to a labelled version. */
export async function restoreLabel(labelId: string): Promise<Result<{ count: number }>> {
  const l = uuid.safeParse(labelId);
  if (!l.success) return fail("Label not found.");
  const { supabase, user } = await requireUser();
  if (!(await allowAttempt([{ key: `restore-label:user:${user.id}`, max: 10, windowSeconds: 600 }]))) return fail(SLOW);
  const { count, error } = await history.restoreLabel(supabase, l.data);
  return count === null ? fail(friendlyDbError(error, "Couldn't restore that version.")) : { ok: true, count };
}
