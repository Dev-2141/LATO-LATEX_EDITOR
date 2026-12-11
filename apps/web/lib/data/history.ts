import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Time Rewind: file history and labelled versions. Every call uses the
 * signed-in user's own client, so Row Level Security decides what they see;
 * history itself is written only by the database.
 */

type Db = SupabaseClient;

export type RevisionAction = "create" | "edit" | "rename" | "delete" | "restore" | "revert";

export type RevisionMeta = {
  id: number;
  fileId: string;
  path: string;
  kind: "text" | "binary";
  action: RevisionAction;
  author: string;
  size: number;
  startedAt: string;
  savedAt: string;
  blobSha: string | null;
};

export type Revision = RevisionMeta & { projectId: string; content: string | null };

export type Label = {
  id: string;
  name: string;
  mainFile: string;
  fileCount: number;
  lastRevision: number;
  author: string;
  createdAt: string;
};

export type LabelledFile = {
  fileId: string;
  path: string;
  kind: "text" | "binary";
  content: string | null;
  blobSha: string | null;
  size: number;
};

const META = "id, file_id, path, kind, action, author_name, size_bytes, started_at, saved_at, blob_sha";

type MetaRow = {
  id: number;
  file_id: string;
  path: string;
  kind: string;
  action: string;
  author_name: string;
  size_bytes: number;
  started_at: string;
  saved_at: string;
  blob_sha: string | null;
};

function toMeta(r: MetaRow): RevisionMeta {
  return {
    id: Number(r.id),
    fileId: r.file_id,
    path: r.path,
    kind: r.kind === "binary" ? "binary" : "text",
    action: r.action as RevisionAction,
    author: r.author_name,
    size: r.size_bytes,
    startedAt: r.started_at,
    savedAt: r.saved_at,
    blobSha: r.blob_sha,
  };
}

export async function listRevisions(db: Db, projectId: string, fileId: string, limit = 200): Promise<RevisionMeta[]> {
  const { data } = await db
    .from("file_revisions")
    .select(META)
    .eq("project_id", projectId)
    .eq("file_id", fileId)
    .order("id", { ascending: false })
    .limit(limit);
  return (data ?? []).map(toMeta);
}

export async function getRevision(db: Db, revisionId: number): Promise<Revision | null> {
  const { data } = await db.from("file_revisions").select(`${META}, project_id, content`).eq("id", revisionId).maybeSingle();
  if (!data) return null;
  return { ...toMeta(data), projectId: data.project_id, content: data.content };
}

/** The revision just before `revisionId` for the same file (what it changed from). */
export async function previousRevision(db: Db, projectId: string, fileId: string, revisionId: number) {
  const { data } = await db
    .from("file_revisions")
    .select("id, content, path")
    .eq("project_id", projectId)
    .eq("file_id", fileId)
    .lt("id", revisionId)
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ? { id: Number(data.id), content: data.content as string | null, path: data.path as string } : null;
}

export async function restoreRevision(db: Db, revisionId: number) {
  const { data, error } = await db.rpc("restore_revision", { p_revision: revisionId });
  return { fileId: (data as string | null) ?? null, error };
}

export async function listLabels(db: Db, projectId: string): Promise<Label[]> {
  const { data } = await db
    .from("project_labels")
    .select("id, name, main_file, file_count, last_revision, author_name, created_at")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })
    .limit(500);
  return (data ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    mainFile: r.main_file,
    fileCount: r.file_count,
    lastRevision: Number(r.last_revision),
    author: r.author_name,
    createdAt: r.created_at,
  }));
}

export async function getLabel(db: Db, labelId: string) {
  const { data } = await db
    .from("project_labels")
    .select("id, project_id, name, last_revision")
    .eq("id", labelId)
    .maybeSingle();
  return data ? { id: data.id as string, projectId: data.project_id as string, name: data.name as string, lastRevision: Number(data.last_revision) } : null;
}

export async function createLabel(db: Db, projectId: string, name: string) {
  const { data, error } = await db.from("project_labels").insert({ project_id: projectId, name }).select("id").single();
  return { id: (data?.id as string | undefined) ?? null, error };
}

export async function renameLabel(db: Db, labelId: string, name: string) {
  const { data, error } = await db.from("project_labels").update({ name }).eq("id", labelId).select("id");
  return { ok: (data?.length ?? 0) === 1, error };
}

export async function deleteLabel(db: Db, labelId: string) {
  const { data, error } = await db.from("project_labels").delete().eq("id", labelId).select("id");
  return { ok: (data?.length ?? 0) === 1, error };
}

export async function restoreLabel(db: Db, labelId: string) {
  const { data, error } = await db.rpc("restore_label", { p_label: labelId });
  return { count: (data as number | null) ?? null, error };
}

/** Every file as it was at a revision id (a label's `lastRevision`). */
export async function filesAt(db: Db, projectId: string, revision: number): Promise<LabelledFile[] | null> {
  const { data, error } = await db.rpc("files_at", { p_project: projectId, p_revision: revision });
  if (error) return null;
  return ((data ?? []) as { file_id: string; path: string; kind: string; content: string | null; blob_sha: string | null; size_bytes: number }[]).map(
    (r) => ({
      fileId: r.file_id,
      path: r.path,
      kind: r.kind === "binary" ? "binary" : "text",
      content: r.content,
      blobSha: r.blob_sha,
      size: r.size_bytes,
    }),
  );
}
