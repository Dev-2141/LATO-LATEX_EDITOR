import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Every database call for project files goes through here, always with the
 * signed-in user's own client, so Row Level Security applies to all of it.
 */

export type FileMeta = {
  id: string;
  path: string;
  kind: "text" | "binary";
  mime: string | null;
  size: number;
  version: number;
  blobSha: string | null;
  updatedAt: string;
};

export type BinnedFile = { id: string; path: string; deletedAt: string };

export type ProjectInfo = {
  id: string;
  name: string;
  ownerId: string;
  mainFile: string;
  engine: string;
  spellLanguage: string;
  isTemplate: boolean;
  deletedAt: string | null;
};

type Db = SupabaseClient;
type DbError = { code?: string; message?: string } | null;

const META = "id, path, kind, mime, size_bytes, version, blob_sha, updated_at";

function toMeta(r: {
  id: string;
  path: string;
  kind: string;
  mime: string | null;
  size_bytes: number;
  version: number;
  blob_sha: string | null;
  updated_at: string;
}): FileMeta {
  return {
    id: r.id,
    path: r.path,
    kind: r.kind === "binary" ? "binary" : "text",
    mime: r.mime,
    size: r.size_bytes,
    version: r.version,
    blobSha: r.blob_sha,
    updatedAt: r.updated_at,
  };
}

export async function getProject(db: Db, projectId: string): Promise<ProjectInfo | null> {
  const { data } = await db
    .from("projects")
    .select("id, name, owner_id, main_file, engine, spell_language, is_template, deleted_at")
    .eq("id", projectId)
    .maybeSingle();
  if (!data) return null;
  return {
    id: data.id,
    name: data.name,
    ownerId: data.owner_id,
    mainFile: data.main_file,
    engine: data.engine,
    spellLanguage: (data.spell_language as string | undefined) ?? "en-US",
    isTemplate: data.is_template,
    deletedAt: data.deleted_at,
  };
}

export async function getRole(db: Db, projectId: string, userId: string) {
  const { data } = await db
    .from("project_members")
    .select("role")
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  return (data?.role as "owner" | "editor" | "commenter" | "viewer" | undefined) ?? null;
}

export async function listFiles(db: Db, projectId: string): Promise<FileMeta[] | null> {
  const { data, error } = await db
    .from("project_files")
    .select(META)
    .eq("project_id", projectId)
    .is("deleted_at", null)
    .order("path")
    .limit(2000);
  if (error || !data) return null;
  return data.map(toMeta);
}

export async function listBin(db: Db, projectId: string): Promise<BinnedFile[]> {
  const { data } = await db
    .from("project_files")
    .select("id, path, deleted_at")
    .eq("project_id", projectId)
    .not("deleted_at", "is", null)
    .order("deleted_at", { ascending: false })
    .limit(200);
  return (data ?? []).map((r) => ({ id: r.id, path: r.path, deletedAt: r.deleted_at as string }));
}

/** Text of several files at once (for the build, and for .bib keys). */
export async function textContents(db: Db, projectId: string, ids?: string[]) {
  let q = db
    .from("project_files")
    .select("id, path, content, version")
    .eq("project_id", projectId)
    .eq("kind", "text")
    .is("deleted_at", null)
    .limit(2000);
  if (ids) q = q.in("id", ids);
  const { data, error } = await q;
  if (error || !data) return null;
  return data as { id: string; path: string; content: string; version: number }[];
}

export async function loadText(db: Db, fileId: string) {
  const { data } = await db
    .from("project_files")
    .select("id, project_id, content, version, kind, deleted_at")
    .eq("id", fileId)
    .maybeSingle();
  if (!data || data.kind !== "text" || data.deleted_at) return null;
  return { id: data.id, projectId: data.project_id as string, content: data.content as string, version: data.version as number };
}

export async function fileById(db: Db, fileId: string) {
  const { data } = await db
    .from("project_files")
    .select(`${META}, project_id, deleted_at`)
    .eq("id", fileId)
    .maybeSingle();
  if (!data || data.deleted_at) return null;
  return { ...toMeta(data), projectId: data.project_id as string };
}

export async function liveFileAt(db: Db, projectId: string, path: string) {
  const { data } = await db
    .from("project_files")
    .select(META)
    .eq("project_id", projectId)
    .eq("path", path)
    .is("deleted_at", null)
    .maybeSingle();
  return data ? toMeta(data) : null;
}

export async function saveText(db: Db, fileId: string, content: string, baseVersion: number) {
  const { data, error } = await db.rpc("save_file", { p_file: fileId, p_content: content, p_base_version: baseVersion });
  return { version: (data as number | null) ?? null, error: error as DbError };
}

export async function createText(db: Db, projectId: string, path: string, content: string) {
  const { data, error } = await db
    .from("project_files")
    .insert({ project_id: projectId, path, content, kind: "text" })
    .select(META)
    .single();
  return { file: data ? toMeta(data) : null, error: error as DbError };
}

/** Stores bytes once per project; returns their SHA-256 (computed by the database). */
export async function putBlob(db: Db, projectId: string, bytes: Uint8Array) {
  const { data, error } = await db.rpc("put_blob", { p_project: projectId, p_b64: Buffer.from(bytes).toString("base64") });
  return { sha: (data as string | null) ?? null, error: error as DbError };
}

export async function createBinary(db: Db, projectId: string, path: string, sha: string, mime: string) {
  const { data, error } = await db
    .from("project_files")
    .insert({ project_id: projectId, path, kind: "binary", blob_sha: sha, mime, content: "" })
    .select(META)
    .single();
  return { file: data ? toMeta(data) : null, error: error as DbError };
}

export async function replaceBinary(db: Db, fileId: string, sha: string, mime: string) {
  const { data, error } = await db
    .from("project_files")
    .update({ blob_sha: sha, mime })
    .eq("id", fileId)
    .select(META)
    .single();
  return { file: data ? toMeta(data) : null, error: error as DbError };
}

export async function replaceText(db: Db, fileId: string, content: string) {
  const { data, error } = await db
    .from("project_files")
    .update({ content })
    .eq("id", fileId)
    .select(META)
    .single();
  return { file: data ? toMeta(data) : null, error: error as DbError };
}

export async function renameFile(db: Db, fileId: string, path: string) {
  const { data, error } = await db
    .from("project_files")
    .update({ path })
    .eq("id", fileId)
    .is("deleted_at", null)
    .select(META)
    .maybeSingle();
  return { file: data ? toMeta(data) : null, error: error as DbError };
}

export async function renameFolder(db: Db, projectId: string, from: string, to: string) {
  const { data, error } = await db.rpc("rename_folder", { p_project: projectId, p_from: from, p_to: to });
  return { count: (data as number | null) ?? 0, error: error as DbError };
}

export async function binFile(db: Db, fileId: string) {
  const { data, error } = await db
    .from("project_files")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", fileId)
    .is("deleted_at", null)
    .select("id")
    .maybeSingle();
  return { ok: Boolean(data), error: error as DbError };
}

export async function binFolder(db: Db, projectId: string, folder: string) {
  const { data, error } = await db.rpc("bin_folder", { p_project: projectId, p_folder: folder });
  return { count: (data as number | null) ?? 0, error: error as DbError };
}

export async function restoreFile(db: Db, fileId: string) {
  const { data, error } = await db
    .from("project_files")
    .update({ deleted_at: null })
    .eq("id", fileId)
    .select(META)
    .maybeSingle();
  return { file: data ? toMeta(data) : null, error: error as DbError };
}

export async function setMainFile(db: Db, projectId: string, path: string) {
  const { data, error } = await db
    .from("projects")
    .update({ main_file: path })
    .eq("id", projectId)
    .select("id")
    .maybeSingle();
  return { ok: Boolean(data), error: error as DbError };
}

export async function setEngine(db: Db, projectId: string, engine: string) {
  const { data, error } = await db.from("projects").update({ engine }).eq("id", projectId).select("id").maybeSingle();
  return { ok: Boolean(data), error: error as DbError };
}

/** Blob bytes as base64, by hash. RLS limits this to the caller's projects. */
export async function getBlobs(db: Db, projectId: string, shas: string[]) {
  const { data, error } = await db.rpc("get_blobs", { p_project: projectId, p_shas: shas });
  if (error || !data) return null;
  return data as { sha256: string; b64: string }[];
}
