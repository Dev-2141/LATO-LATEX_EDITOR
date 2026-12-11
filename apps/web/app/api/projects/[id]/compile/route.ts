import { NextResponse, type NextRequest } from "next/server";
import { getBlobs, getProject, listFiles, textContents } from "@/lib/data/project-files";
import { cacheGet, cachePut } from "@/lib/files/blob-cache";
import { ForgeError, forgeCompile, type ForgeFile } from "@/lib/forge";
import { parseTexLog } from "@/lib/tex/log-parser";
import { apiFail as fail, apiUser } from "@/lib/security/api-user";
import { allowAttempt } from "@/lib/security/rate-limit";
import { uuidSchema } from "@/lib/validation";

export const maxDuration = 300;

const MAX_BUILD_BYTES = 280 * 1024 * 1024; // what Forge accepts, as base64

/**
 * Builds a project's PDF. The files are read with the user's own session,
 * so Row Level Security decides what they may build; Forge never sees the
 * database or the user's credentials.
 */
export async function POST(request: NextRequest, ctx: RouteContext<"/api/projects/[id]/compile">) {
  const auth = await apiUser(request);
  if ("response" in auth) return auth.response;
  const { supabase, user } = auth;

  const { id } = await ctx.params;
  const projectId = uuidSchema.safeParse(id);
  if (!projectId.success) return fail(404, "Project not found.");

  if (!(await allowAttempt([{ key: `forge:user:${user.id}`, max: 30, windowSeconds: 5 * 60 }]))) {
    return fail(429, "You're building very often. Please wait a minute and try again.");
  }

  const project = await getProject(supabase, projectId.data);
  if (!project || project.deletedAt) return fail(404, "Project not found.");

  const [files, texts] = await Promise.all([listFiles(supabase, project.id), textContents(supabase, project.id)]);
  if (!files || !texts) return fail(500, "Couldn't read the project files.");
  if (!files.some((f) => f.path === project.mainFile && f.kind === "text")) {
    return fail(400, `The main file ${project.mainFile} is missing.`);
  }

  // Images and other binaries: from the cache when we can, else the database.
  const binaries = files.filter((f) => f.kind === "binary" && f.blobSha);
  const needed = [...new Set(binaries.map((f) => f.blobSha!))];
  const blobs = new Map<string, string>();
  const missing: string[] = [];
  for (const sha of needed) {
    const hit = cacheGet(project.id, sha);
    if (hit) blobs.set(sha, hit);
    else missing.push(sha);
  }
  for (let i = 0; i < missing.length; i += 8) {
    const batch = await getBlobs(supabase, project.id, missing.slice(i, i + 8));
    if (!batch) return fail(500, "Couldn't read the project's images.");
    for (const b of batch) {
      blobs.set(b.sha256, b.b64);
      cachePut(project.id, b.sha256, b.b64);
    }
  }

  const forgeFiles: ForgeFile[] = texts.map((t) => ({ path: t.path, content: t.content }));
  let total = forgeFiles.reduce((n, f) => n + f.content.length, 0);
  for (const f of binaries) {
    const b64 = blobs.get(f.blobSha!);
    if (!b64) continue;
    forgeFiles.push({ path: f.path, content: b64, encoding: "base64" });
    total += b64.length;
  }
  if (total > MAX_BUILD_BYTES) {
    return fail(413, "This project is too large to build in one go (over about 200 MB). Remove unused images.");
  }

  try {
    const result = await forgeCompile({ main: project.mainFile, engine: project.engine, files: forgeFiles });
    const issues = parseTexLog(result.log, project.mainFile);
    if (result.pdfTooLarge) {
      issues.unshift({
        level: "error",
        message: `The PDF built fine but is ${Math.round(result.pdfTooLarge / 1024 / 1024)} MB, over the 100 MB preview limit.`,
        hint: "Large photos make large PDFs. Save photos as .jpg, or shrink them before uploading.",
      });
    }
    if (result.timedOut) {
      issues.unshift({
        level: "error",
        message: "The build took too long and was stopped.",
        hint: "Look for a loop that never ends, or a very heavy figure.",
      });
    }
    return NextResponse.json(
      {
        ok: result.ok,
        ms: result.ms,
        engine: result.engine,
        pdf: result.pdf,
        issues,
        log: result.log.slice(-60_000),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    if (err instanceof ForgeError) {
      const status = err.kind === "busy" ? 503 : err.kind === "rejected" ? 400 : 502;
      const message =
        err.kind === "busy"
          ? "Forge is busy with another build. Trying again…"
          : err.kind === "unconfigured" || err.kind === "unreachable"
            ? "The compile service isn't running. Start Forge (see README) and try again."
            : `Forge refused the build: ${err.message}`;
      return fail(status, message);
    }
    console.error("[forge] unexpected", err instanceof Error ? err.name : "unknown");
    return fail(500, "The build failed unexpectedly.");
  }
}
