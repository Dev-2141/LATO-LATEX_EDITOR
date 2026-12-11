import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { ForgeError, forgeCompile } from "@/lib/forge";
import { parseTexLog } from "@/lib/tex/log-parser";
import { allowAttempt } from "@/lib/security/rate-limit";
import { isSameOrigin } from "@/lib/security/same-origin";
import { uuidSchema } from "@/lib/validation";

export const maxDuration = 120;

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers: { "cache-control": "no-store" } });
}

/**
 * Builds a project's PDF. The files are read with the user's own session,
 * so Row Level Security decides what they may build; Forge never sees the
 * database or the user's credentials.
 */
export async function POST(request: NextRequest, ctx: RouteContext<"/api/projects/[id]/compile">) {
  if (!isSameOrigin(request)) return fail(403, "Cross-site request refused.");

  const { id } = await ctx.params;
  const projectId = uuidSchema.safeParse(id);
  if (!projectId.success) return fail(404, "Project not found.");

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return fail(401, "Please sign in again.");
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2") return fail(403, "2-step sign-in required.");

  if (!(await allowAttempt([{ key: `forge:user:${auth.user.id}`, max: 30, windowSeconds: 5 * 60 }]))) {
    return fail(429, "You're building very often. Please wait a minute and try again.");
  }

  const { data: project } = await supabase
    .from("projects")
    .select("id, main_file, engine, deleted_at")
    .eq("id", projectId.data)
    .maybeSingle();
  if (!project || project.deleted_at) return fail(404, "Project not found.");

  const { data: files, error } = await supabase
    .from("project_files")
    .select("path, content")
    .eq("project_id", project.id)
    .limit(200);
  if (error || !files) return fail(500, "Couldn't read the project files.");
  if (!files.some((f) => f.path === project.main_file)) return fail(400, `The main file ${project.main_file} is missing.`);

  try {
    const result = await forgeCompile({
      main: project.main_file,
      engine: project.engine,
      files: files.map((f) => ({ path: f.path, content: f.content })),
    });
    const issues = parseTexLog(result.log, project.main_file);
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
