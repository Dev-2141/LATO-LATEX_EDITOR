import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Workspace } from "@/components/editor/workspace";
import { requireUser } from "@/lib/auth";
import { getProject, getRole, listFiles, textContents } from "@/lib/data/project-files";
import { extensionOf } from "@/lib/files/kinds";
import { uuidSchema } from "@/lib/validation";

export const metadata: Metadata = { title: "Editor" };

export default async function EditorPage({ params }: PageProps<"/projects/[id]">) {
  const { id } = await params;
  const projectId = uuidSchema.safeParse(id);
  if (!projectId.success) notFound();

  const { supabase, user } = await requireUser();
  const project = await getProject(supabase, projectId.data);
  if (!project || project.deletedAt) notFound();

  const [files, role] = await Promise.all([listFiles(supabase, project.id), getRole(supabase, project.id, user.id)]);
  if (!files) notFound();

  // Send the main file and .bib files (for \cite suggestions) with the page;
  // other files load when opened.
  const preload = files
    .filter((f) => f.kind === "text" && (f.path === project.mainFile || extensionOf(f.path) === "bib"))
    .map((f) => f.id);
  const texts = preload.length ? ((await textContents(supabase, project.id, preload)) ?? []) : [];

  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const effectiveRole = role ?? "viewer";

  return (
    <Workspace
      nonce={nonce}
      project={{ id: project.id, name: project.name, engine: project.engine, mainFile: project.mainFile }}
      files={files}
      texts={Object.fromEntries(texts.map((t) => [t.id, { content: t.content, version: t.version }]))}
      canEdit={effectiveRole === "owner" || effectiveRole === "editor"}
      isOwner={effectiveRole === "owner"}
    />
  );
}
