"use server";

import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { logActivity } from "@/lib/activity";
import { checkRemote, DEFAULT_GIT_HOSTS, hostList, tokenUser, BRANCH_PATTERN } from "@/lib/bridges/git-remote";
import { gitError, guardedHttp, hasCommit, openRemote, planPull, pushSnapshot, readTree, type Remote, type SnapFile } from "@/lib/bridges/git-sync";
import { writeProjectFiles } from "@/lib/bridges/write";
import * as files from "@/lib/data/project-files";
import { openSecret, sealSecret, secretsConfigured } from "@/lib/security/secret-box";
import { allowAttempt } from "@/lib/security/rate-limit";

const id = z.uuid();
type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const fail = (error: string) => ({ ok: false as const, error });

// Hosts this LATO may contact: the well-known ones plus LATO_GIT_HOSTS.
// LATO_GIT_INSECURE_HOSTS (plain http) exists only for local tests and is
// limited to this machine's loopback address.
const allowedHosts = () => [...DEFAULT_GIT_HOSTS, ...hostList(process.env.LATO_GIT_HOSTS)];
const insecureHosts = () => hostList(process.env.LATO_GIT_INSECURE_HOSTS).filter((h) => /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(h));
const httpFor = () => {
  const allowed = new Set(allowedHosts());
  const insecure = new Set(insecureHosts());
  return guardedHttp((host, protocol) => (protocol === "https:" && allowed.has(host)) || (protocol === "http:" && insecure.has(host)));
};
const tokenContext = (userId: string, host: string) => `git:${userId}:${host}`;

export type GitStatus = {
  configured: boolean;
  link: { url: string; host: string; provider: string; branch: string; lastCommit: string | null; lastSyncedAt: string | null; lastSyncedBy: string | null } | null;
  hasToken: boolean;
  tokenHint: string | null;
  canManage: boolean;
  canSync: boolean;
  hosts: string[];
};

export async function gitStatus(projectId: string): Promise<GitStatus | null> {
  const pid = id.safeParse(projectId);
  if (!pid.success) return null;
  const { supabase, user } = await requireUser();
  const role = await files.getRole(supabase, pid.data, user.id);
  if (!role) return null;
  const { data: link } = await supabase.from("git_links").select("remote_url, branch, last_commit, last_synced_at, last_synced_by").eq("project_id", pid.data).maybeSingle();
  let parsed: ReturnType<typeof checkRemote> | null = null;
  if (link) parsed = checkRemote(link.remote_url, allowedHosts(), insecureHosts());
  const host = parsed?.ok ? parsed.host : null;
  const { data: tok } = host ? await supabase.from("git_tokens").select("hint").eq("host", host).maybeSingle() : { data: null };
  let by: string | null = null;
  if (link?.last_synced_by) {
    const { data: p } = await supabase.from("profiles").select("display_name").eq("id", link.last_synced_by).maybeSingle();
    by = p?.display_name ?? null;
  }
  return {
    configured: secretsConfigured(),
    link: link
      ? {
          url: link.remote_url,
          host: host ?? "",
          provider: parsed?.ok ? parsed.provider : "",
          branch: link.branch,
          lastCommit: link.last_commit,
          lastSyncedAt: link.last_synced_at,
          lastSyncedBy: by,
        }
      : null,
    hasToken: Boolean(tok),
    tokenHint: tok?.hint ?? null,
    canManage: role === "owner",
    canSync: role === "owner" || role === "editor",
    hosts: allowedHosts(),
  };
}

/** Saves (or replaces) your access token for a Git host, encrypted. */
export async function saveGitToken(input: { host: string; token: string }): Promise<Result> {
  const parsed = z
    .object({ host: z.string().max(260), token: z.string().trim().min(10).max(400).regex(/^[\x21-\x7e]+$/, "Paste the token only.") })
    .safeParse(input);
  if (!parsed.success) return fail("Paste the access token on its own (no spaces).");
  const host = parsed.data.host.toLowerCase();
  if (![...allowedHosts(), ...insecureHosts()].includes(host)) return fail("That Git host isn't allowed here.");
  if (!secretsConfigured()) return fail("This LATO has no secret key set (LATO_SECRET_KEY), so it can't store tokens safely.");
  const { supabase, user } = await requireUser();
  if (!(await allowAttempt([{ key: `gittoken:user:${user.id}`, max: 20, windowSeconds: 60 * 60 }]))) return fail("Too many changes. Try again later.");
  const token_enc = sealSecret(parsed.data.token, tokenContext(user.id, host));
  const hint = parsed.data.token.slice(-4);
  // Replace an existing token, else add one. (An upsert would also try to
  // update the host column, which the database rightly doesn't allow.)
  const replaced = await supabase.from("git_tokens").update({ token_enc, hint }).eq("host", host).select("host");
  const { error } = replaced.error || (replaced.data ?? []).length > 0 ? replaced : await supabase.from("git_tokens").insert({ host, token_enc, hint });
  if (error) return fail(error.code === "23514" ? "You can keep up to 20 Git tokens." : "Couldn't save the token.");
  return { ok: true };
}

export async function removeGitToken(host: string): Promise<Result> {
  const { supabase } = await requireUser();
  const { error } = await supabase.from("git_tokens").delete().eq("host", String(host).toLowerCase().slice(0, 260));
  return error ? fail("Couldn't remove the token.") : { ok: true };
}

/** Links the project to a repository branch (owner only; the database checks too). */
export async function linkGit(input: { projectId: string; url: string; branch: string }): Promise<Result<{ url: string }>> {
  const pid = id.safeParse(input.projectId);
  if (!pid.success) return fail("Project not found.");
  const remote = checkRemote(String(input.url ?? ""), allowedHosts(), insecureHosts());
  if (!remote.ok) return remote;
  const branch = String(input.branch ?? "").trim() || "main";
  if (!BRANCH_PATTERN.test(branch)) return fail("That branch name isn't valid.");
  const { supabase, user } = await requireUser();
  if ((await files.getRole(supabase, pid.data, user.id)) !== "owner") return fail("Only the project owner can link it to Git.");
  const { data: existing } = await supabase.from("git_links").select("project_id").eq("project_id", pid.data).maybeSingle();
  const { error } = existing
    ? await supabase.from("git_links").update({ remote_url: remote.url, branch }).eq("project_id", pid.data)
    : await supabase.from("git_links").insert({ project_id: pid.data, remote_url: remote.url, branch });
  if (error) return fail(error.code === "42501" ? "Only the project owner can link it to Git." : "Couldn't save the link.");
  return { ok: true, url: remote.url };
}

export async function unlinkGit(projectId: string): Promise<Result> {
  const pid = id.safeParse(projectId);
  if (!pid.success) return fail("Project not found.");
  const { supabase } = await requireUser();
  const { data, error } = await supabase.from("git_links").delete().eq("project_id", pid.data).select("project_id");
  if (error || !data?.length) return fail("Only the project owner can remove the link.");
  return { ok: true };
}

/** Everything a push or pull needs, checked: role, link, token, rate limit. */
async function prepare(projectId: string) {
  const pid = id.safeParse(projectId);
  if (!pid.success) return { error: "Project not found." } as const;
  const { supabase, user } = await requireUser();
  const role = await files.getRole(supabase, pid.data, user.id);
  if (role !== "owner" && role !== "editor") return { error: "Only owners and editors can push or pull." } as const;
  if (!(await allowAttempt([{ key: `git:user:${user.id}`, max: 30, windowSeconds: 10 * 60 }, { key: `git:project:${pid.data}`, max: 60, windowSeconds: 10 * 60 }]))) {
    return { error: "Lots of Git activity just now. Wait a few minutes and try again." } as const;
  }
  const { data: link } = await supabase.from("git_links").select("remote_url, branch, last_commit").eq("project_id", pid.data).maybeSingle();
  if (!link) return { error: "This project isn't linked to Git yet." } as const;
  const checked = checkRemote(link.remote_url, allowedHosts(), insecureHosts());
  if (!checked.ok) return { error: "This link points to a host that's no longer allowed. Ask the owner to update it." } as const;
  const { data: tok } = await supabase.from("git_tokens").select("token_enc").eq("host", checked.host).maybeSingle();
  if (!tok) return { error: `Add your ${checked.provider} access token first.`, needsToken: checked.host } as const;
  const token = openSecret(tok.token_enc, tokenContext(user.id, checked.host));
  if (!token) return { error: "Your saved token can't be read any more (the server key changed). Add it again." , needsToken: checked.host } as const;
  const remote: Remote = { url: checked.url, branch: link.branch, username: tokenUser(checked.host), token, http: httpFor() };
  return { supabase, user, projectId: pid.data, remote, lastCommit: (link.last_commit as string | null) ?? null } as const;
}

/** The project's current files, as bytes for Git. */
async function snapshot(db: Awaited<ReturnType<typeof requireUser>>["supabase"], projectId: string): Promise<SnapFile[] | null> {
  const list = await files.listFiles(db, projectId);
  const texts = await files.textContents(db, projectId);
  if (!list || !texts) return null;
  const textBy = new Map(texts.map((t) => [t.path, t.content]));
  const out: SnapFile[] = [];
  const binaries = list.filter((f) => f.kind === "binary" && f.blobSha);
  const blobs = new Map<string, string>();
  for (let i = 0; i < binaries.length; i += 20) {
    const got = await files.getBlobs(db, projectId, binaries.slice(i, i + 20).map((f) => f.blobSha!));
    if (!got) return null;
    for (const b of got) blobs.set(b.sha256, b.b64);
  }
  for (const f of list) {
    if (f.kind === "text") out.push({ path: f.path, kind: "text", text: textBy.get(f.path) ?? "" });
    else if (f.blobSha && blobs.has(f.blobSha)) out.push({ path: f.path, kind: "binary", bytes: Buffer.from(blobs.get(f.blobSha)!, "base64"), mime: f.mime ?? "" });
  }
  return out;
}

async function recordSync(db: Awaited<ReturnType<typeof requireUser>>["supabase"], projectId: string, before: string | null, after: string) {
  // Only move the sync point if nobody else moved it meanwhile.
  let q = db.from("git_links").update({ last_commit: after }).eq("project_id", projectId);
  q = before ? q.eq("last_commit", before) : q.is("last_commit", null);
  const { data } = await q.select("project_id");
  return Boolean(data?.length);
}

export async function gitPush(input: { projectId: string; message: string }): Promise<Result<{ commit: string; changed: number; nothing?: boolean }> & { needsToken?: string }> {
  const message = String(input.message ?? "").replace(/\s+$/, "").slice(0, 2000) || "Update from LATO";
  const ctx = await prepare(input.projectId);
  if ("error" in ctx) return { ok: false, error: ctx.error ?? "", needsToken: "needsToken" in ctx ? ctx.needsToken : undefined };
  const { supabase, user, projectId, remote, lastCommit } = ctx;
  const files_ = await snapshot(supabase, projectId);
  if (!files_) return fail("Couldn't read the project's files.");
  const { data: me } = await supabase.from("profiles").select("display_name").eq("id", user.id).maybeSingle();
  try {
    const repo = await openRemote(remote);
    const res = await pushSnapshot(repo, files_, {
      lastCommit,
      // No real e-mail address leaves LATO.
      author: { name: (me?.display_name || "LATO user").slice(0, 80), email: `${user.id}@users.noreply.lato.invalid` },
      message,
    });
    if (!res.ok) return fail(res.error);
    if (res.commit !== lastCommit) await recordSync(supabase, projectId, lastCommit, res.commit);
    if (!("nothing" in res)) await logActivity(supabase, "git_pushed", { project_id: projectId, commit: res.commit.slice(0, 12), changed: res.changed });
    return { ok: true, commit: res.commit, changed: res.changed, nothing: "nothing" in res ? true : undefined };
  } catch (e) {
    console.error("[git] push failed", e instanceof Error ? e.name : "error");
    return fail(gitError(e));
  }
}

export type PullSummary = { commit: string; added: string[]; updated: string[]; merged: string[]; binned: string[]; conflicts: { path: string; copy: string }[]; ignored: { path: string; reason: string }[]; upToDate?: boolean };

export async function gitPull(projectId: string): Promise<Result<PullSummary> & { needsToken?: string }> {
  const ctx = await prepare(projectId);
  if ("error" in ctx) return { ok: false, error: ctx.error ?? "", needsToken: "needsToken" in ctx ? ctx.needsToken : undefined };
  const { supabase, projectId: pid, remote, lastCommit } = ctx;
  try {
    const repo = await openRemote(remote);
    if (!repo.head) return fail("That branch has no commits yet. Push first.");
    if (repo.head === lastCommit) return { ok: true, commit: repo.head, added: [], updated: [], merged: [], binned: [], conflicts: [], ignored: [], upToDate: true };
    const current = await snapshot(supabase, pid);
    if (!current) return fail("Couldn't read the project's files.");
    const base = (await hasCommit(repo, lastCommit)) ? await readTree(repo, lastCommit!) : null;
    const plan = planPull(base, await readTree(repo, repo.head), new Map(current.map((f) => [f.path, f])));
    const existing = new Set(current.map((f) => f.path));
    const written = await writeProjectFiles(
      supabase,
      pid,
      plan.write.map((f) => (f.kind === "text" ? { path: f.path, kind: "text" as const, text: f.text } : { path: f.path, kind: "binary" as const, bytes: f.bytes, mime: f.mime })),
    );
    const failed = written.filter((w) => !w.ok);
    if (failed.length) {
      // Don't move the sync point: the next pull will try these again.
      return fail(`Couldn't save ${failed.length} file${failed.length === 1 ? "" : "s"}: ${failed.slice(0, 3).map((w) => `${w.path} (${!w.ok ? w.error : ""})`).join(", ")}.`);
    }
    const list = (await files.listFiles(supabase, pid)) ?? [];
    for (const path of plan.bin) {
      const f = list.find((x) => x.path === path);
      if (f) await files.binFile(supabase, f.id);
    }
    await recordSync(supabase, pid, lastCommit, repo.head);
    await logActivity(supabase, "git_pulled", { project_id: pid, commit: repo.head.slice(0, 12), files: plan.write.length + plan.bin.length });
    const copies = new Set(plan.conflicts.map((c) => c.copy));
    return {
      ok: true,
      commit: repo.head,
      added: plan.write.filter((f) => !existing.has(f.path) && !copies.has(f.path)).map((f) => f.path),
      updated: plan.write.filter((f) => existing.has(f.path) && !plan.merged.includes(f.path)).map((f) => f.path),
      merged: plan.merged,
      binned: plan.bin,
      conflicts: plan.conflicts,
      ignored: plan.ignored,
    };
  } catch (e) {
    console.error("[git] pull failed", e instanceof Error ? e.name : "error");
    return fail(gitError(e));
  }
}
