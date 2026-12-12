import "server-only";
import {
  createBinary,
  createText,
  liveFileAt,
  putBlob,
  replaceBinary,
  replaceText,
  type FileMeta,
} from "@/lib/data/project-files";
import { friendlyDbError } from "@/lib/files/kinds";
import type { ReadyFile } from "./archive";

type Db = Parameters<typeof liveFileAt>[0];

export type WriteOutcome =
  | { path: string; ok: true; file: FileMeta; replaced: boolean; unchanged?: boolean }
  | { path: string; ok: false; error: string };

/**
 * Writes one checked file into a project with the user's own session, so
 * Row Level Security decides. Replaces a file of the same kind at the same
 * path (its old text stays in history); refuses to swap kinds.
 */
export async function writeProjectFile(db: Db, projectId: string, f: ReadyFile): Promise<WriteOutcome> {
  const existing = await liveFileAt(db, projectId, f.path);
  if (existing && existing.kind !== f.kind) return { path: f.path, ok: false, error: "A different kind of file already has this name." };
  if (f.kind === "text") {
    const res = existing ? await replaceText(db, existing.id, f.text) : await createText(db, projectId, f.path, f.text);
    return res.file
      ? { path: f.path, ok: true, file: res.file, replaced: Boolean(existing) }
      : { path: f.path, ok: false, error: friendlyDbError(res.error, "Couldn't save this file.") };
  }
  const blob = await putBlob(db, projectId, f.bytes);
  if (!blob.sha) return { path: f.path, ok: false, error: friendlyDbError(blob.error, "Couldn't store this file.") };
  if (existing?.blobSha === blob.sha) return { path: f.path, ok: true, file: existing, replaced: false, unchanged: true };
  const res = existing ? await replaceBinary(db, existing.id, blob.sha, f.mime) : await createBinary(db, projectId, f.path, blob.sha, f.mime);
  return res.file
    ? { path: f.path, ok: true, file: res.file, replaced: Boolean(existing) }
    : { path: f.path, ok: false, error: friendlyDbError(res.error, "Couldn't save this file.") };
}

export async function writeProjectFiles(db: Db, projectId: string, files: ReadyFile[]) {
  const out: WriteOutcome[] = [];
  for (const f of files) out.push(await writeProjectFile(db, projectId, f));
  return out;
}
