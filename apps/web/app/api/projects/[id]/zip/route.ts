import { zipSync, strToU8, type Zippable } from "fflate";
import { logActivity } from "@/lib/activity";
import { type NextRequest } from "next/server";
import { filesAt, getLabel } from "@/lib/data/history";
import { getProject, listFiles, textContents } from "@/lib/data/project-files";
import { loadBlobs } from "@/lib/files/load-blobs";
import { apiFail as fail, apiUser } from "@/lib/security/api-user";
import { allowAttempt } from "@/lib/security/rate-limit";
import { uuidSchema } from "@/lib/validation";

export const maxDuration = 120;

const MAX_ZIP_INPUT = 300 * 1024 * 1024;
const STORED = new Set(["png", "jpg", "jpeg", "pdf"]); // already compressed

type Entry = { path: string; text?: string; b64?: string };

/**
 * Downloads a project as a zip: the current files, or with ?label=<id> the
 * files as they were at that labelled version. Files are read with the
 * user's own session, so only members can download.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/api/projects/[id]/zip">) {
  const auth = await apiUser(request, { mutating: false });
  if ("response" in auth) return auth.response;
  const { supabase, user } = auth;

  const { id } = await ctx.params;
  const projectId = uuidSchema.safeParse(id);
  if (!projectId.success) return fail(404, "Project not found.");
  const labelParam = request.nextUrl.searchParams.get("label");
  const labelId = labelParam ? uuidSchema.safeParse(labelParam) : null;
  if (labelId && !labelId.success) return fail(404, "Version not found.");

  if (!(await allowAttempt([{ key: `zip:user:${user.id}`, max: 30, windowSeconds: 10 * 60 }]))) {
    return fail(429, "Too many downloads. Please wait a few minutes.");
  }

  const project = await getProject(supabase, projectId.data);
  if (!project) return fail(404, "Project not found.");

  let entries: Entry[];
  const shas: string[] = [];
  let labelName: string | null = null;
  if (labelId) {
    const label = await getLabel(supabase, labelId.data);
    if (!label || label.projectId !== project.id) return fail(404, "Version not found.");
    labelName = label.name;
    const files = await filesAt(supabase, project.id, label.lastRevision);
    if (!files) return fail(500, "Couldn't read that version.");
    entries = files.map((f) => {
      if (f.kind === "binary" && f.blobSha) shas.push(f.blobSha);
      return f.kind === "binary" ? { path: f.path, b64: f.blobSha ?? "" } : { path: f.path, text: f.content ?? "" };
    });
  } else {
    const [files, texts] = await Promise.all([listFiles(supabase, project.id), textContents(supabase, project.id)]);
    if (!files || !texts) return fail(500, "Couldn't read the project files.");
    entries = texts.map((t) => ({ path: t.path, text: t.content }));
    for (const f of files) {
      if (f.kind === "binary" && f.blobSha) {
        shas.push(f.blobSha);
        entries.push({ path: f.path, b64: f.blobSha });
      }
    }
  }

  const blobs = await loadBlobs(supabase, project.id, shas);
  if (!blobs) return fail(500, "Couldn't read the project's images.");
  await logActivity(supabase, "project_downloaded", { project_id: project.id, ...(labelName ? { version: labelName.slice(0, 80) } : {}) });

  const tree: Zippable = {};
  let total = 0;
  for (const e of entries) {
    let data: Uint8Array;
    if (e.b64 !== undefined) {
      const b64 = blobs.get(e.b64);
      if (!b64) continue;
      data = Buffer.from(b64, "base64");
    } else {
      data = strToU8(e.text ?? "");
    }
    total += data.length;
    if (total > MAX_ZIP_INPUT) return fail(413, "This project is too large to download as one zip.");
    const ext = e.path.slice(e.path.lastIndexOf(".") + 1).toLowerCase();
    tree[e.path] = [data, { level: STORED.has(ext) ? 0 : 6 }];
  }
  tree[".lato-project.json"] = strToU8(
    JSON.stringify(
      { app: "LATO", name: project.name, main: project.mainFile, engine: project.engine, label: labelName, exported: new Date().toISOString() },
      null,
      2,
    ) + "\n",
  );

  const zip = zipSync(tree);
  const base = `${project.name}${labelName ? ` - ${labelName}` : ""}`;
  const ascii = base.replace(/[^\w .-]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 80) || "lato-project";
  return new Response(Buffer.from(zip), {
    headers: {
      "content-type": "application/zip",
      "content-length": String(zip.length),
      "content-disposition": `attachment; filename="${ascii}.zip"; filename*=UTF-8''${encodeURIComponent(base.slice(0, 120))}.zip`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
