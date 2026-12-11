import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Workspace } from "@/components/editor/workspace";
import { requireUser } from "@/lib/auth";
import { uuidSchema } from "@/lib/validation";

export const metadata: Metadata = { title: "Editor" };

export default async function EditorPage({ params }: PageProps<"/projects/[id]">) {
  const { id } = await params;
  const projectId = uuidSchema.safeParse(id);
  if (!projectId.success) notFound();

  const { supabase, user } = await requireUser();
  const { data: project } = await supabase
    .from("projects")
    .select("id, name, owner_id, main_file, engine, deleted_at")
    .eq("id", projectId.data)
    .maybeSingle();
  if (!project || project.deleted_at) notFound();

  const [{ data: file }, { data: membership }] = await Promise.all([
    supabase
      .from("project_files")
      .select("id, path, content, version")
      .eq("project_id", project.id)
      .eq("path", project.main_file)
      .maybeSingle(),
    supabase
      .from("project_members")
      .select("role")
      .eq("project_id", project.id)
      .eq("user_id", user.id)
      .maybeSingle(),
  ]);
  if (!file) notFound();

  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const role = membership?.role ?? "viewer";

  return (
    <Workspace
      nonce={nonce}
      project={{ id: project.id, name: project.name, engine: project.engine }}
      file={{ id: file.id, path: file.path, content: file.content, version: file.version }}
      canEdit={role === "owner" || role === "editor"}
      canChangeEngine={role === "owner"}
    />
  );
}
