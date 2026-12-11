"use server";

import { randomBytes } from "node:crypto";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { colorSlot, signTicket } from "@/lib/collab/ticket";
import * as collab from "@/lib/data/collab";
import { getRole } from "@/lib/data/project-files";
import { collabConfig, siteUrl } from "@/lib/env";
import { friendlyDbError } from "@/lib/files/kinds";
import { allowAttempt } from "@/lib/security/rate-limit";

const uuid = z.uuid();
type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const fail = (error: string) => ({ ok: false as const, error });
const SLOW = "Slow down a little, then try again.";

const anchorSchema = z.object({ from: z.string().min(1).max(400), to: z.string().min(1).max(400) }).strict();

async function myName(db: Awaited<ReturnType<typeof requireUser>>["supabase"], userId: string, email?: string) {
  const { data } = await db.from("profiles").select("display_name").eq("id", userId).maybeSingle();
  return (data?.display_name || email?.split("@")[0] || "Someone").slice(0, 80);
}

// --- Pair-write tickets -----------------------------------------------------------

/**
 * A 90-second pass to one live document (or the project's presence channel).
 * The database decides the role; the collab service enforces it.
 */
export async function collabTicket(input: { projectId: string; file: string }): Promise<
  Result<{ token: string; gen: string | null; role: collab.Role; url: string; color: number }>
> {
  const cfg = collabConfig();
  if (!cfg) return fail("Live co-editing is not set up on this server.");
  const p = uuid.safeParse(input.projectId);
  const isPresence = input.file === "presence";
  const f = isPresence ? null : uuid.safeParse(input.file);
  if (!p.success || (f && !f.success)) return fail("Not found.");
  const { supabase, user } = await requireUser();
  if (!(await allowAttempt([{ key: `collab-ticket:user:${user.id}`, max: 300, windowSeconds: 600 }]))) return fail(SLOW);

  let role: collab.Role | null;
  let gen: string | null = null;
  if (f?.success) {
    const opened = await collab.collabOpen(supabase, f.data);
    if (!opened || opened.projectId !== p.data) return fail("That file is no longer available.");
    role = opened.role;
    gen = opened.gen;
  } else {
    // The membership row is hidden by the database once access has expired.
    role = await getRole(supabase, p.data, user.id);
  }
  if (!role) return fail("You no longer have access to this project.");
  const name = await myName(supabase, user.id, user.email);
  const token = signTicket(cfg.ticketSecret, { userId: user.id, name, projectId: p.data, file: isPresence ? "presence" : f!.data!, gen, role });
  return { ok: true, token, gen, role, url: cfg.publicUrl, color: colorSlot(user.id) };
}

// --- Sharing ------------------------------------------------------------------------

export async function loadSharing(projectId: string): Promise<Result<{ people: collab.Person[]; invites: collab.Invite[] }>> {
  const p = uuid.safeParse(projectId);
  if (!p.success) return fail("Project not found.");
  const { supabase } = await requireUser();
  const list = await collab.people(supabase, p.data);
  if (!list) return fail("You no longer have access to this project.");
  const me = list.find((x) => x.isYou);
  const inv = me?.role === "owner" ? await collab.invites(supabase, p.data) : [];
  return { ok: true, people: list, invites: inv };
}

const inviteSchema = z.object({
  projectId: uuid,
  role: z.enum(["editor", "commenter", "viewer"]),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .pipe(z.email("Enter a valid email address."))
    .nullable(),
  days: z.number().int().min(1).max(90),
  maxUses: z.number().int().min(1).max(500),
  accessExpires: z.boolean(),
});

/** Makes an invite link. The token is shown once; the database keeps only its hash. */
export async function createInvite(input: z.input<typeof inviteSchema>): Promise<Result<{ url: string; invites: collab.Invite[] }>> {
  const parsed = inviteSchema.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Check the invite details.");
  const { supabase, user } = await requireUser();
  if (!(await allowAttempt([{ key: `invite:user:${user.id}`, max: 30, windowSeconds: 3600 }]))) return fail(SLOW);
  const token = randomBytes(32).toString("base64url");
  const { id, error } = await collab.createInvite(supabase, { ...parsed.data, token });
  if (!id) return fail(friendlyDbError(error, "Only the project owner can invite people."));
  return { ok: true, url: `${siteUrl()}/join/${token}`, invites: await collab.invites(supabase, parsed.data.projectId) };
}

export async function revokeInvite(input: { projectId: string; inviteId: string }): Promise<Result<{ invites: collab.Invite[] }>> {
  const p = uuid.safeParse(input.projectId);
  const i = uuid.safeParse(input.inviteId);
  if (!p.success || !i.success) return fail("Invite not found.");
  const { supabase, user } = await requireUser();
  if (!(await allowAttempt([{ key: `share:user:${user.id}`, max: 60, windowSeconds: 600 }]))) return fail(SLOW);
  const { ok, error } = await collab.revokeInvite(supabase, i.data);
  if (!ok) return fail(friendlyDbError(error, "Couldn't end that link."));
  return { ok: true, invites: await collab.invites(supabase, p.data) };
}

export async function setMemberRole(input: { projectId: string; userId: string; role: string }): Promise<Result> {
  const parsed = z.object({ projectId: uuid, userId: uuid, role: z.enum(["editor", "commenter", "viewer"]) }).safeParse(input);
  if (!parsed.success) return fail("Choose editor, commenter or viewer.");
  const { supabase, user } = await requireUser();
  if (!(await allowAttempt([{ key: `share:user:${user.id}`, max: 60, windowSeconds: 600 }]))) return fail(SLOW);
  const { ok, error } = await collab.setMemberRole(supabase, parsed.data.projectId, parsed.data.userId, parsed.data.role);
  return ok ? { ok: true } : fail(friendlyDbError(error, "Only the project owner can change roles."));
}

export async function removeMember(input: { projectId: string; userId: string }): Promise<Result> {
  const parsed = z.object({ projectId: uuid, userId: uuid }).safeParse(input);
  if (!parsed.success) return fail("Person not found.");
  const { supabase, user } = await requireUser();
  if (!(await allowAttempt([{ key: `share:user:${user.id}`, max: 60, windowSeconds: 600 }]))) return fail(SLOW);
  const { ok, error } = await collab.removeMember(supabase, parsed.data.projectId, parsed.data.userId);
  return ok ? { ok: true } : fail(friendlyDbError(error, "Couldn't remove that person."));
}

// --- Margin notes and Redline ---------------------------------------------------------

export async function listNotes(input: { projectId: string; fileId: string }) {
  const p = uuid.safeParse(input.projectId);
  const f = uuid.safeParse(input.fileId);
  if (!p.success || !f.success) return null;
  const { supabase } = await requireUser();
  return collab.notesForFile(supabase, p.data, f.data);
}

export async function noteCounts(projectId: string) {
  const p = uuid.safeParse(projectId);
  if (!p.success) return {};
  const { supabase } = await requireUser();
  return collab.openCounts(supabase, p.data);
}

async function notesAllowed(userId: string) {
  return allowAttempt([{ key: `notes:user:${userId}`, max: 120, windowSeconds: 60 }]);
}

const body = z
  .string()
  .transform((s) => s.trim())
  .pipe(z.string().min(1, "Write something first.").max(4000, "Keep notes under 4000 characters."));

export async function addNote(input: {
  fileId: string;
  body: string;
  threadId?: string | null;
  anchor?: { from: string; to: string } | null;
  quote?: string | null;
  line?: number | null;
  mentions?: string[];
}): Promise<Result<{ id: string }>> {
  const parsed = z
    .object({
      fileId: uuid,
      body,
      threadId: uuid.nullable().default(null),
      anchor: anchorSchema.nullable().default(null),
      quote: z.string().max(1000).nullable().default(null),
      line: z.number().int().min(1).max(1_000_000).nullable().default(null),
      mentions: z.array(uuid).max(20).default([]),
    })
    .safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Couldn't add that note.");
  const d = parsed.data;
  if (!d.threadId && !d.anchor) return fail("Select some text to comment on.");
  const { supabase, user } = await requireUser();
  if (!(await notesAllowed(user.id))) return fail(SLOW);
  const { id, error } = await collab.addComment(supabase, { ...d, anchor: d.threadId ? null : d.anchor });
  return id ? { ok: true, id } : fail(friendlyDbError(error, "You can read this project but not comment on it."));
}

export async function editNote(input: { id: string; body: string }): Promise<Result> {
  const parsed = z.object({ id: uuid, body }).safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Couldn't save that note.");
  const { supabase, user } = await requireUser();
  if (!(await notesAllowed(user.id))) return fail(SLOW);
  const { ok, error } = await collab.editComment(supabase, parsed.data.id, parsed.data.body);
  return ok ? { ok: true } : fail(friendlyDbError(error, "You can only edit your own notes."));
}

export async function deleteNote(id: string): Promise<Result> {
  const parsed = uuid.safeParse(id);
  if (!parsed.success) return fail("Note not found.");
  const { supabase, user } = await requireUser();
  if (!(await notesAllowed(user.id))) return fail(SLOW);
  const { ok, error } = await collab.deleteComment(supabase, parsed.data);
  return ok ? { ok: true } : fail(friendlyDbError(error, "You can only delete your own notes."));
}

export async function resolveNote(input: { id: string; resolved: boolean }): Promise<Result> {
  const parsed = z.object({ id: uuid, resolved: z.boolean() }).safeParse(input);
  if (!parsed.success) return fail("Note not found.");
  const { supabase, user } = await requireUser();
  if (!(await notesAllowed(user.id))) return fail(SLOW);
  const { ok, error } = await collab.resolveThread(supabase, parsed.data.id, parsed.data.resolved);
  return ok ? { ok: true } : fail(friendlyDbError(error, "Only editors or the note's author can resolve it."));
}

const suggestionText = z.string().max(20000, "That suggestion is too long (20,000 characters).");

/** Creates a suggestion, or reshapes one of your own that is still open. */
export async function saveSuggestion(input: {
  id?: string | null;
  fileId: string;
  anchor: { from: string; to: string };
  original: string;
  replacement: string;
  line?: number | null;
}): Promise<Result<{ id: string }>> {
  const parsed = z
    .object({
      id: uuid.nullable().default(null),
      fileId: uuid,
      anchor: anchorSchema,
      original: suggestionText,
      replacement: suggestionText,
      line: z.number().int().min(1).max(1_000_000).nullable().default(null),
    })
    .safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Couldn't save that suggestion.");
  const d = parsed.data;
  if (d.original === d.replacement) return fail("Nothing changed.");
  const { supabase, user } = await requireUser();
  if (!(await allowAttempt([{ key: `suggest:user:${user.id}`, max: 240, windowSeconds: 60 }]))) return fail(SLOW);
  if (d.id) {
    const { ok, error } = await collab.updateSuggestion(supabase, { id: d.id, anchor: d.anchor, original: d.original, replacement: d.replacement });
    return ok ? { ok: true, id: d.id } : fail(friendlyDbError(error, "Couldn't update that suggestion."));
  }
  const { id, error } = await collab.addSuggestion(supabase, d);
  return id ? { ok: true, id } : fail(friendlyDbError(error, "You can read this project but not suggest changes."));
}

export async function decideSuggestion(input: { id: string; status: "accepted" | "rejected" | "withdrawn" }): Promise<Result> {
  const parsed = z.object({ id: uuid, status: z.enum(["accepted", "rejected", "withdrawn"]) }).safeParse(input);
  if (!parsed.success) return fail("Suggestion not found.");
  const { supabase, user } = await requireUser();
  if (!(await notesAllowed(user.id))) return fail(SLOW);
  const { ok, error } = await collab.decideSuggestion(supabase, parsed.data.id, parsed.data.status);
  return ok ? { ok: true } : fail(friendlyDbError(error, "Only editors can accept or reject suggestions."));
}

// --- Notifications ----------------------------------------------------------------------

export async function myNotifications(projectId?: string) {
  const p = projectId ? uuid.safeParse(projectId) : null;
  if (p && !p.success) return [];
  const { supabase } = await requireUser();
  return collab.notifications(supabase, { projectId: p?.data, limit: 30 });
}

export async function markNotificationsRead(ids: number[]): Promise<Result> {
  const parsed = z.array(z.number().int().positive()).max(200).safeParse(ids);
  if (!parsed.success) return fail("Bad request.");
  const { supabase } = await requireUser();
  const { ok } = await collab.markNotificationsRead(supabase, parsed.data);
  return ok ? { ok: true } : fail("Couldn't update.");
}
