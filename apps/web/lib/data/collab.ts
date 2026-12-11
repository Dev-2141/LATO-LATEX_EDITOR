import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Sharing, Margin notes and Redline. Every call uses the signed-in user's own
 * client; the database functions check roles (and 2-step sign-in) themselves.
 */

type Db = SupabaseClient;
type DbError = { code?: string; message?: string } | null;

export type Role = "owner" | "editor" | "commenter" | "viewer";

export type Person = {
  userId: string;
  name: string;
  email: string | null;
  role: Role;
  expiresAt: string | null;
  isYou: boolean;
};

export type Invite = {
  id: string;
  email: string | null;
  role: Exclude<Role, "owner">;
  expiresAt: string;
  maxUses: number;
  uses: number;
  accessExpires: boolean;
  createdAt: string;
  revokedAt: string | null;
};

export type Anchor = { from: string; to: string };

export type Note = {
  id: string;
  fileId: string;
  threadId: string | null;
  authorId: string | null;
  body: string;
  anchor: Anchor | null;
  quote: string | null;
  line: number | null;
  mentions: string[];
  resolvedAt: string | null;
  resolvedBy: string | null;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
};

export type Suggestion = {
  id: string;
  fileId: string;
  authorId: string | null;
  anchor: Anchor;
  original: string;
  replacement: string;
  line: number | null;
  status: "open" | "accepted" | "rejected" | "withdrawn";
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
};

export type Notification = {
  id: number;
  projectId: string;
  projectName: string | null;
  fileId: string | null;
  kind: "mention" | "reply" | "suggestion";
  actorName: string;
  excerpt: string;
  createdAt: string;
  readAt: string | null;
};

// --- People and invites -------------------------------------------------------

export async function people(db: Db, projectId: string): Promise<Person[] | null> {
  const { data, error } = await db.rpc("project_people", { p_project: projectId });
  if (error || !data) return null;
  return (data as Record<string, unknown>[]).map((r) => ({
    userId: r.user_id as string,
    name: r.display_name as string,
    email: (r.email as string | null) ?? null,
    role: r.role as Role,
    expiresAt: (r.expires_at as string | null) ?? null,
    isYou: Boolean(r.is_you),
  }));
}

export async function invites(db: Db, projectId: string): Promise<Invite[]> {
  const { data } = await db
    .from("project_invites")
    .select("id, email, role, expires_at, max_uses, uses, access_expires, created_at, revoked_at")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })
    .limit(100);
  return (data ?? []).map((r) => ({
    id: r.id,
    email: r.email,
    role: r.role,
    expiresAt: r.expires_at,
    maxUses: r.max_uses,
    uses: r.uses,
    accessExpires: r.access_expires,
    createdAt: r.created_at,
    revokedAt: r.revoked_at,
  }));
}

export async function createInvite(
  db: Db,
  i: { projectId: string; role: string; email: string | null; days: number; maxUses: number; accessExpires: boolean; token: string },
): Promise<{ id: string | null; error: DbError }> {
  const { data, error } = await db.rpc("create_invite", {
    p_project: i.projectId,
    p_role: i.role,
    p_email: i.email,
    p_days: i.days,
    p_max_uses: i.maxUses,
    p_access_expires: i.accessExpires,
    p_token: i.token,
  });
  return { id: (data as string | null) ?? null, error };
}

export async function revokeInvite(db: Db, inviteId: string) {
  const { error } = await db.rpc("revoke_invite", { p_invite: inviteId });
  return { ok: !error, error };
}

export async function setMemberRole(db: Db, projectId: string, userId: string, role: string) {
  const { error } = await db.rpc("set_member_role", { p_project: projectId, p_user: userId, p_role: role });
  return { ok: !error, error };
}

export async function removeMember(db: Db, projectId: string, userId: string) {
  const { error } = await db.rpc("remove_member", { p_project: projectId, p_user: userId });
  return { ok: !error, error };
}

export type InvitePreview = {
  projectName: string;
  role: Role;
  invitedBy: string;
  expiresAt: string;
  status: "ok" | "revoked" | "expired" | "used" | "wrong_account";
  forEmail: boolean;
  accessExpires: boolean;
};

export async function invitePreview(db: Db, token: string): Promise<InvitePreview | null> {
  const { data } = await db.rpc("invite_preview", { p_token: token });
  const r = (data as Record<string, unknown>[] | null)?.[0];
  if (!r) return null;
  return {
    projectName: r.project_name as string,
    role: r.role as Role,
    invitedBy: r.invited_by as string,
    expiresAt: r.expires_at as string,
    status: r.status as InvitePreview["status"],
    forEmail: Boolean(r.for_email),
    accessExpires: Boolean(r.access_expires),
  };
}

export async function acceptInvite(db: Db, token: string): Promise<{ projectId: string | null; error: DbError }> {
  const { data, error } = await db.rpc("accept_invite", { p_token: token });
  const r = (data as Record<string, unknown>[] | null)?.[0];
  return { projectId: (r?.project_id as string | undefined) ?? null, error };
}

// --- Live documents -------------------------------------------------------------

export async function collabOpen(db: Db, fileId: string) {
  const { data, error } = await db.rpc("collab_open", { p_file: fileId });
  const r = (data as Record<string, unknown>[] | null)?.[0];
  if (error || !r) return null;
  return { projectId: r.project_id as string, role: r.role as Role, gen: r.gen as string };
}

// --- Notes and suggestions --------------------------------------------------------

function toNote(r: Record<string, unknown>): Note {
  return {
    id: r.id as string,
    fileId: r.file_id as string,
    threadId: (r.thread_id as string | null) ?? null,
    authorId: (r.author_id as string | null) ?? null,
    body: r.body as string,
    anchor: (r.anchor as Anchor | null) ?? null,
    quote: (r.quote as string | null) ?? null,
    line: (r.line as number | null) ?? null,
    mentions: (r.mentions as string[] | null) ?? [],
    resolvedAt: (r.resolved_at as string | null) ?? null,
    resolvedBy: (r.resolved_by as string | null) ?? null,
    createdAt: r.created_at as string,
    editedAt: (r.edited_at as string | null) ?? null,
    deleted: r.deleted_at !== null && r.deleted_at !== undefined,
  };
}

function toSuggestion(r: Record<string, unknown>): Suggestion {
  return {
    id: r.id as string,
    fileId: r.file_id as string,
    authorId: (r.author_id as string | null) ?? null,
    anchor: r.anchor as Anchor,
    original: r.original as string,
    replacement: r.replacement as string,
    line: (r.line as number | null) ?? null,
    status: r.status as Suggestion["status"],
    decidedBy: (r.decided_by as string | null) ?? null,
    decidedAt: (r.decided_at as string | null) ?? null,
    createdAt: r.created_at as string,
  };
}

export async function notesForFile(db: Db, projectId: string, fileId: string) {
  const [c, s] = await Promise.all([
    db
      .from("file_comments")
      .select("id, file_id, thread_id, author_id, body, anchor, quote, line, mentions, resolved_at, resolved_by, created_at, edited_at, deleted_at")
      .eq("project_id", projectId)
      .eq("file_id", fileId)
      .order("created_at")
      .limit(2000),
    db
      .from("file_suggestions")
      .select("id, file_id, author_id, anchor, original, replacement, line, status, decided_by, decided_at, created_at")
      .eq("project_id", projectId)
      .eq("file_id", fileId)
      .order("created_at")
      .limit(2000),
  ]);
  if (c.error || s.error) return null;
  return { notes: (c.data ?? []).map(toNote), suggestions: (s.data ?? []).map(toSuggestion) };
}

/** Open threads and suggestions per file, for the file list badges. */
export async function openCounts(db: Db, projectId: string) {
  const [c, s] = await Promise.all([
    db.from("file_comments").select("file_id").eq("project_id", projectId).is("thread_id", null).is("resolved_at", null).is("deleted_at", null).limit(5000),
    db.from("file_suggestions").select("file_id").eq("project_id", projectId).eq("status", "open").limit(5000),
  ]);
  const counts: Record<string, number> = {};
  for (const r of [...(c.data ?? []), ...(s.data ?? [])]) counts[r.file_id] = (counts[r.file_id] ?? 0) + 1;
  return counts;
}

export async function addComment(
  db: Db,
  c: { fileId: string; body: string; threadId: string | null; anchor: Anchor | null; quote: string | null; line: number | null; mentions: string[] },
) {
  const { data, error } = await db.rpc("add_comment", {
    p_file: c.fileId,
    p_body: c.body,
    p_thread: c.threadId,
    p_anchor: c.anchor,
    p_quote: c.quote,
    p_line: c.line,
    p_mentions: c.mentions,
  });
  return { id: (data as string | null) ?? null, error };
}

export async function editComment(db: Db, id: string, body: string) {
  const { error } = await db.rpc("edit_comment", { p_comment: id, p_body: body });
  return { ok: !error, error };
}

export async function deleteComment(db: Db, id: string) {
  const { error } = await db.rpc("delete_comment", { p_comment: id });
  return { ok: !error, error };
}

export async function resolveThread(db: Db, id: string, resolved: boolean) {
  const { error } = await db.rpc("resolve_thread", { p_comment: id, p_resolved: resolved });
  return { ok: !error, error };
}

export async function addSuggestion(db: Db, s: { fileId: string; anchor: Anchor; original: string; replacement: string; line: number | null }) {
  const { data, error } = await db.rpc("add_suggestion", {
    p_file: s.fileId,
    p_anchor: s.anchor,
    p_original: s.original,
    p_replacement: s.replacement,
    p_line: s.line,
  });
  return { id: (data as string | null) ?? null, error };
}

export async function updateSuggestion(db: Db, s: { id: string; anchor: Anchor; original: string; replacement: string }) {
  const { error } = await db.rpc("update_suggestion", {
    p_suggestion: s.id,
    p_anchor: s.anchor,
    p_original: s.original,
    p_replacement: s.replacement,
  });
  return { ok: !error, error };
}

export async function decideSuggestion(db: Db, id: string, status: "accepted" | "rejected" | "withdrawn") {
  const { error } = await db.rpc("decide_suggestion", { p_suggestion: id, p_status: status });
  return { ok: !error, error };
}

// --- Notifications ------------------------------------------------------------------

export async function notifications(db: Db, { projectId, unreadOnly = false, limit = 50 }: { projectId?: string; unreadOnly?: boolean; limit?: number }) {
  let q = db
    .from("notifications")
    .select("id, project_id, file_id, kind, actor_name, excerpt, created_at, read_at, projects(name)")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (projectId) q = q.eq("project_id", projectId);
  if (unreadOnly) q = q.is("read_at", null);
  const { data } = await q;
  return (data ?? []).map(
    (r): Notification => ({
      id: r.id,
      projectId: r.project_id,
      projectName: (r.projects as unknown as { name: string } | null)?.name ?? null,
      fileId: r.file_id,
      kind: r.kind,
      actorName: r.actor_name,
      excerpt: r.excerpt,
      createdAt: r.created_at,
      readAt: r.read_at,
    }),
  );
}

export async function markNotificationsRead(db: Db, ids: number[]) {
  if (ids.length === 0) return { ok: true };
  const { error } = await db.from("notifications").update({ read_at: new Date().toISOString() }).in("id", ids).is("read_at", null);
  return { ok: !error };
}
