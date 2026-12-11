import type { NextRequest } from "next/server";
import { fileById, getBlobs } from "@/lib/data/project-files";
import { BINARY_TYPES, extensionOf } from "@/lib/files/kinds";
import { apiFail as fail, apiUser } from "@/lib/security/api-user";
import { uuidSchema } from "@/lib/validation";

/**
 * Sends one file's bytes to a project member: images inline (for the
 * preview), everything else as a download. The response can't run scripts
 * or be sniffed into another type.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/api/projects/[id]/files/[fileId]">) {
  const auth = await apiUser(request, { mutating: false });
  if ("response" in auth) return auth.response;
  const { supabase } = auth;

  const { id, fileId } = await ctx.params;
  const p = uuidSchema.safeParse(id);
  const f = uuidSchema.safeParse(fileId);
  if (!p.success || !f.success) return fail(404, "File not found.");

  const file = await fileById(supabase, f.data);
  if (!file || file.projectId !== p.data) return fail(404, "File not found.");

  const name = file.path.split("/").pop() ?? "file";
  const safeName = name.replace(/[^A-Za-z0-9._ -]/g, "_");
  const headers = new Headers({
    "cache-control": "private, max-age=0, must-revalidate",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "cross-origin-resource-policy": "same-origin",
    etag: `"${file.blobSha ?? file.version}"`,
  });
  if (request.headers.get("if-none-match") === headers.get("etag")) return new Response(null, { status: 304, headers });

  if (file.kind === "text") {
    const { data } = await supabase.from("project_files").select("content").eq("id", file.id).maybeSingle();
    if (!data) return fail(404, "File not found.");
    headers.set("content-type", "text/plain; charset=utf-8");
    headers.set("content-disposition", `attachment; filename="${safeName}"`);
    return new Response(data.content as string, { headers });
  }

  const blobs = await getBlobs(supabase, p.data, [file.blobSha!]);
  const blob = blobs?.[0];
  if (!blob) return fail(404, "File not found.");
  const type = BINARY_TYPES[extensionOf(file.path)];
  const inline = Boolean(type?.inline) && request.nextUrl.searchParams.get("download") !== "1";
  headers.set("content-type", type?.mime ?? "application/octet-stream");
  headers.set("content-disposition", `${inline ? "inline" : "attachment"}; filename="${safeName}"`);
  return new Response(Buffer.from(blob.b64, "base64"), { headers });
}
