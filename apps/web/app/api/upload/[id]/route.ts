import { NextResponse, type NextRequest } from "next/server";
import {
  createBinary,
  createText,
  getProject,
  getRole,
  liveFileAt,
  putBlob,
  replaceBinary,
  replaceText,
  type FileMeta,
} from "@/lib/data/project-files";
import {
  MAX_UPLOAD_REQUEST_BYTES,
  checkContent,
  cleanUploadName,
  friendlyDbError,
  pathProblem,
} from "@/lib/files/kinds";
import { apiFail as fail, apiUser } from "@/lib/security/api-user";
import { allowAttempt } from "@/lib/security/rate-limit";
import { readCapped } from "@/lib/security/read-capped";
import { prepareFiles, readZip } from "@/lib/bridges/archive";
import { writeProjectFiles } from "@/lib/bridges/write";
import { uuidSchema } from "@/lib/validation";

export const maxDuration = 120;

type Outcome = { name: string; ok: true; file: FileMeta; replaced: boolean } | { name: string; ok: false; error: string };

/**
 * Uploads files into a project. This route is outside the proxy (which
 * would buffer and cap the body), so it checks everything itself: same site,
 * session, 2-step, role, rate limit, size, name and real file type.
 */
export async function POST(request: NextRequest, ctx: RouteContext<"/api/upload/[id]">) {
  const auth = await apiUser(request);
  if ("response" in auth) return auth.response;
  const { supabase, user } = auth;

  const { id } = await ctx.params;
  const projectId = uuidSchema.safeParse(id);
  if (!projectId.success) return fail(404, "Project not found.");

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.startsWith("multipart/form-data")) return fail(415, "Send the files as a form upload.");

  const project = await getProject(supabase, projectId.data);
  if (!project || project.deletedAt) return fail(404, "Project not found.");
  const role = await getRole(supabase, project.id, user.id);
  if (role !== "owner" && role !== "editor") return fail(403, "You can't add files to this project.");

  const raw = await readCapped(request, MAX_UPLOAD_REQUEST_BYTES);
  if (!raw) return fail(413, "That upload is too large. Send up to 60 MB at a time, 25 MB per file.");

  let form: FormData;
  try {
    form = await new Response(raw as BodyInit, { headers: { "content-type": contentType } }).formData();
  } catch {
    return fail(400, "That upload couldn't be read.");
  }

  const folder = String(form.get("folder") ?? "").replace(/^\/+|\/+$/g, "");
  if (folder && pathProblem(folder, { folder: true })) return fail(400, "That folder name isn't allowed.");

  const files = form.getAll("files").filter((f): f is File => f instanceof File);
  if (files.length === 0) return fail(400, "No files were sent.");
  if (files.length > 50) return fail(400, "Upload up to 50 files at a time.");

  if (!(await allowAttempt([{ key: `upload:user:${user.id}`, max: 300, windowSeconds: 10 * 60 }]))) {
    return fail(429, "You're uploading very quickly. Please wait a few minutes.");
  }

  const results: Outcome[] = [];
  for (const f of files) {
    // A .zip is unpacked into the folder, keeping its own folders.
    if (/\.zip$/i.test(f.name)) {
      let unpacked: ReturnType<typeof readZip>;
      try {
        unpacked = readZip(new Uint8Array(await f.arrayBuffer()));
      } catch (e) {
        results.push({ name: f.name.slice(0, 120), ok: false, error: e instanceof Error ? e.message : "That archive couldn't be read." });
        continue;
      }
      const { ready, skipped } = prepareFiles(unpacked.files, { keepTopFolder: true });
      for (const s of [...unpacked.skipped, ...skipped]) results.push({ name: s.path, ok: false, error: `Skipped: ${s.reason}.` });
      const placed = ready
        .map((r) => ({ ...r, path: folder ? `${folder}/${r.path}` : r.path }))
        .filter((r) => {
          const problem = pathProblem(r.path);
          if (problem) results.push({ name: r.path, ok: false, error: problem });
          return !problem;
        });
      for (const w of await writeProjectFiles(supabase, project.id, placed)) {
        results.push(w.ok ? { name: w.path, ok: true, file: w.file, replaced: w.replaced } : { name: w.path, ok: false, error: w.error });
      }
      continue;
    }
    const name = cleanUploadName(f.name);
    if (!name) {
      results.push({ name: f.name.slice(0, 120), ok: false, error: "That file type isn't supported." });
      continue;
    }
    const path = folder ? `${folder}/${name}` : name;
    const problem = pathProblem(path);
    if (problem) {
      results.push({ name, ok: false, error: problem });
      continue;
    }
    const bytes = new Uint8Array(await f.arrayBuffer());
    const checked = checkContent(path, bytes);
    if ("problem" in checked) {
      results.push({ name, ok: false, error: checked.problem });
      continue;
    }
    const existing = await liveFileAt(supabase, project.id, path);
    if (existing && existing.kind !== checked.kind) {
      results.push({ name, ok: false, error: "A different kind of file already has this name." });
      continue;
    }
    if (checked.kind === "text") {
      const res = existing
        ? await replaceText(supabase, existing.id, checked.text)
        : await createText(supabase, project.id, path, checked.text);
      results.push(
        res.file
          ? { name, ok: true, file: res.file, replaced: Boolean(existing) }
          : { name, ok: false, error: friendlyDbError(res.error, "Couldn't save this file.") },
      );
      continue;
    }
    const blob = await putBlob(supabase, project.id, bytes);
    if (!blob.sha) {
      results.push({ name, ok: false, error: friendlyDbError(blob.error, "Couldn't store this file.") });
      continue;
    }
    const res = existing
      ? await replaceBinary(supabase, existing.id, blob.sha, checked.mime)
      : await createBinary(supabase, project.id, path, blob.sha, checked.mime);
    results.push(
      res.file
        ? { name, ok: true, file: res.file, replaced: Boolean(existing) }
        : { name, ok: false, error: friendlyDbError(res.error, "Couldn't save this file.") },
    );
  }

  return NextResponse.json({ results }, { headers: { "cache-control": "no-store" } });
}
