import { limitMessage, myLimits, projectLimitProblem } from "@/lib/data/limits";
import { logActivity } from "@/lib/activity";
import { NextResponse, type NextRequest } from "next/server";
import { ARCHIVE_LIMITS, guessEngine, guessMain, prepareFiles, readZip, type ReadyFile } from "@/lib/bridges/archive";
import { writeProjectFiles } from "@/lib/bridges/write";
import { apiFail as fail, apiUser } from "@/lib/security/api-user";
import { allowAttempt } from "@/lib/security/rate-limit";
import { readCapped } from "@/lib/security/read-capped";
import { projectNameSchema } from "@/lib/validation";

export const maxDuration = 300;

/**
 * Starts a new project from a .zip. Outside the proxy (like uploads), so it
 * checks everything itself: same site, session, 2-step, rate limit, sizes.
 * Files are written with the user's own session; nothing bypasses RLS.
 */
export async function POST(request: NextRequest) {
  const auth = await apiUser(request);
  if ("response" in auth) return auth.response;
  const { supabase, user } = auth;

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.startsWith("multipart/form-data")) return fail(415, "Send the archive as a form upload.");
  if (!(await allowAttempt([{ key: `project:create:${user.id}`, max: 30, windowSeconds: 60 * 60 }, { key: `import:user:${user.id}`, max: 20, windowSeconds: 60 * 60 }]))) {
    return fail(429, "You're importing very quickly. Please wait a little.");
  }
  const raw = await readCapped(request, ARCHIVE_LIMITS.zipBytes + 1024 * 1024);
  if (!raw) return fail(413, "That archive is too large. The limit is 100 MB.");
  let form: FormData;
  try {
    form = await new Response(raw as BodyInit, { headers: { "content-type": contentType } }).formData();
  } catch {
    return fail(400, "That upload couldn't be read.");
  }
  const archive = form.get("archive");
  if (!(archive instanceof File)) return fail(400, "Choose a .zip file.");

  const limited = await projectLimitProblem(supabase, user.id);
  if (limited) return fail(400, limited);

  let unpacked: ReturnType<typeof readZip>;
  try {
    unpacked = readZip(new Uint8Array(await archive.arrayBuffer()));
  } catch (e) {
    return fail(400, e instanceof Error ? e.message : "That archive couldn't be read.");
  }
  const { ready, skipped } = prepareFiles(unpacked.files);
  skipped.unshift(...unpacked.skipped);
  const texts = ready.filter((f): f is ReadyFile & { kind: "text" } => f.kind === "text");
  const main = guessMain(ready) ?? texts.find((f) => f.path.endsWith(".tex"))?.path ?? null;
  if (!main) {
    const why = skipped.slice(0, 3).map((x) => `${x.path} (${x.reason})`).join(", ");
    return fail(400, why ? `There's no usable .tex file in that archive. Left out: ${why}.` : "There's no .tex file in that archive.");
  }
  const mainFile = texts.find((f) => f.path === main)!;

  const fallbackName = archive.name.replace(/\.zip$/i, "").replace(/[-_]+/g, " ").trim() || "Imported project";
  const name = projectNameSchema.safeParse(String(form.get("name") ?? "").trim() || fallbackName.slice(0, 120));
  if (!name.success) return fail(400, name.error.issues[0]?.message ?? "Choose a different name.");

  // The project and its text files in one step (up to 200), the rest after.
  const first = [mainFile, ...texts.filter((f) => f !== mainFile)].slice(0, 200);
  const { data: projectId, error } = await supabase.rpc("create_project_from_files", {
    p_name: name.data,
    p_engine: guessEngine(mainFile.text),
    p_main: main,
    p_files: first.map((f) => ({ path: f.path, content: f.text })),
  });
  if (error?.code === "54000") return fail(400, limitMessage((await myLimits(supabase)).maxProjects));
  if (error || !projectId) {
    console.error("[import] create failed", error?.code);
    return fail(500, "Couldn't create the project. Please try again.");
  }
  const rest = ready.filter((f) => !first.includes(f as ReadyFile & { kind: "text" }));
  const written = await writeProjectFiles(supabase, projectId as string, rest);
  for (const w of written) if (!w.ok) skipped.push({ path: w.path, reason: w.error.replace(/\.$/, "").toLowerCase() });

  await logActivity(supabase, "project_imported", { project_id: projectId as string, files: ready.length, skipped: skipped.length });
  return NextResponse.json(
    {
      projectId,
      main,
      engine: guessEngine(mainFile.text),
      imported: first.length + written.filter((w) => w.ok).length,
      skipped,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
