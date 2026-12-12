/**
 * The Git side of Bridges: push a project's files to a branch, and pull a
 * branch back with a three-way merge. Works on an in-memory copy of the
 * repository (nothing touches the server's disk), through an HTTP client
 * that only talks to allowed hosts, follows no redirects elsewhere and
 * caps how much it downloads. Uses isomorphic-git (MIT) and node-diff3 (MIT).
 *
 * The database side (who may push, where the token comes from) lives in the
 * server actions; this file only knows about bytes.
 */
import git from "isomorphic-git";
import { createFsFromVolume, Volume } from "memfs";
import { diff3Merge } from "node-diff3";
import { checkContent, kindForPath } from "@/lib/files/kinds";
import { safePath } from "./archive";

export const GIT_LIMITS = { downloadBytes: 200 * 1024 * 1024, requestMs: 120_000, redirects: 3, depth: 50 };

export type SnapFile = { path: string; kind: "text"; text: string } | { path: string; kind: "binary"; bytes: Uint8Array; mime: string };

type GitHttp = Parameters<typeof git.clone>[0]["http"];

/** An isomorphic-git HTTP client that refuses hosts outside `allowed`. */
export function guardedHttp(allowed: (host: string, protocol: string) => boolean, limits = GIT_LIMITS): GitHttp {
  return {
    async request({ url, method = "GET", headers = {}, body }) {
      let target = url;
      const payload = body ? await collect(body as AsyncIterable<Uint8Array>) : undefined;
      for (let hop = 0; ; hop++) {
        const u = new URL(target);
        const host = u.port ? `${u.hostname}:${u.port}` : u.hostname;
        if (!allowed(host.toLowerCase(), u.protocol)) throw new Error(`Refused to contact ${host}.`);
        const res = await fetch(target, {
          method,
          headers,
          body: payload as BodyInit | undefined,
          redirect: "manual",
          signal: AbortSignal.timeout(limits.requestMs),
        });
        if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
          if (hop >= limits.redirects) throw new Error("Too many redirects.");
          target = new URL(res.headers.get("location")!, target).toString();
          continue;
        }
        const hdrs: Record<string, string> = {};
        res.headers.forEach((v, k) => (hdrs[k] = v));
        return { url: target, method, statusCode: res.status, statusMessage: res.statusText, headers: hdrs, body: capped(res, limits.downloadBytes) };
      }
    },
  };
}

async function collect(chunks: AsyncIterable<Uint8Array>) {
  const parts: Uint8Array[] = [];
  for await (const c of chunks) parts.push(c);
  return Buffer.concat(parts);
}

async function* capped(res: Response, cap: number): AsyncGenerator<Uint8Array> {
  if (!res.body) return;
  let total = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    total += value.length;
    if (total > cap) {
      await reader.cancel();
      throw new Error(`The repository is larger than ${Math.round(cap / 1024 / 1024)} MB.`);
    }
    yield value;
  }
}

export type Remote = { url: string; branch: string; username: string; token: string; http: GitHttp };

export type Repo = { fs: ReturnType<typeof createFsFromVolume>; dir: string; head: string | null; remote: Remote };

const authOf = (r: Remote) => () => ({ username: r.username, password: r.token });

/** Friendly words for what can go wrong talking to a Git host. */
export function gitError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const code = (e as { code?: string; data?: { statusCode?: number } })?.code;
  const status = (e as { data?: { statusCode?: number } })?.data?.statusCode;
  if (status === 401 || status === 403 || /401|403|HttpError.*(Unauthorized|Forbidden)/i.test(msg)) return "The Git host refused the token. Check that it's current and can read and write this repository.";
  if (status === 404 || /404/.test(msg)) return "The repository wasn't found. Check the address, and that the token can see it.";
  if (code === "PushRejectedError" || /non-fast-forward|rejected/i.test(msg)) return "Someone else pushed to this branch. Pull first, then push again.";
  if (/Refused to contact|Too many redirects|larger than/.test(msg)) return msg;
  if (/timeout|aborted/i.test(msg)) return "The Git host took too long to answer. Try again.";
  return "Couldn't talk to the Git host. Try again in a moment.";
}

/** An in-memory copy of the branch (or an empty repository if it has no commits yet). */
export async function openRemote(remote: Remote, depth = GIT_LIMITS.depth): Promise<Repo> {
  const fs = createFsFromVolume(new Volume());
  const dir = "/repo";
  const wanted = `refs/heads/${remote.branch}`;
  const refs = await git.listServerRefs({ http: remote.http, url: remote.url, prefix: wanted, onAuth: authOf(remote) });
  const exists = refs.some((r) => r.ref === wanted);
  if (!exists) {
    await git.init({ fs, dir, defaultBranch: remote.branch });
    await git.addRemote({ fs, dir, remote: "origin", url: remote.url });
    return { fs, dir, head: null, remote };
  }
  await git.clone({ fs, http: remote.http, dir, url: remote.url, ref: remote.branch, singleBranch: true, depth, noTags: true, onAuth: authOf(remote) });
  const head = await git.resolveRef({ fs, dir, ref: "HEAD" });
  return { fs, dir, head, remote };
}

/** Every file in a commit, by path. */
export async function readTree(repo: Repo, commit: string): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  const paths = await git.listFiles({ fs: repo.fs, dir: repo.dir, ref: commit });
  for (const filepath of paths) {
    const { blob } = await git.readBlob({ fs: repo.fs, dir: repo.dir, oid: commit, filepath });
    out.set(filepath, blob);
  }
  return out;
}

export async function hasCommit(repo: Repo, oid: string | null): Promise<boolean> {
  if (!oid) return false;
  try {
    await git.readCommit({ fs: repo.fs, dir: repo.dir, oid });
    return true;
  } catch {
    return false;
  }
}

/** True for repository files LATO can hold as they are (so it manages them). */
export function managedPath(path: string): boolean {
  return Boolean(kindForPath(path)) && safePath(path) === path;
}

const bytesOf = (f: SnapFile) => (f.kind === "text" ? new TextEncoder().encode(f.text) : f.bytes);
const same = (a: Uint8Array | undefined, b: Uint8Array | undefined) => !!a && !!b && a.length === b.length && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

export type PushResult = { ok: true; commit: string; changed: number; created: boolean } | { ok: true; commit: string; changed: 0; nothing: true } | { ok: false; error: string; behind?: boolean };

/**
 * Commits the project's files on top of the branch and pushes. Refuses when
 * the branch moved since the last sync (pull first). Files in the repository
 * that LATO can't hold (README.md is fine; .github/, .gitignore, .py…) are
 * left alone; managed files missing from the project are deleted.
 */
export async function pushSnapshot(
  repo: Repo,
  files: SnapFile[],
  opts: { lastCommit: string | null; author: { name: string; email: string }; message: string },
): Promise<PushResult> {
  const { fs, dir } = repo;
  if (repo.head && repo.head !== opts.lastCommit) {
    return { ok: false, behind: true, error: "The branch has changes LATO hasn't seen yet. Pull first, then push." };
  }
  const before = repo.head ? await readTree(repo, repo.head) : new Map<string, Uint8Array>();
  const wanted = new Map(files.map((f) => [f.path, bytesOf(f)]));
  let changed = 0;
  for (const [path, bytes] of wanted) {
    if (same(before.get(path), bytes)) continue;
    const parent = path.includes("/") ? `${dir}/${path.slice(0, path.lastIndexOf("/"))}` : dir;
    fs.mkdirSync(parent, { recursive: true });
    fs.writeFileSync(`${dir}/${path}`, bytes);
    await git.add({ fs, dir, filepath: path });
    changed++;
  }
  for (const path of before.keys()) {
    if (wanted.has(path) || !managedPath(path)) continue;
    fs.unlinkSync(`${dir}/${path}`);
    await git.remove({ fs, dir, filepath: path });
    changed++;
  }
  if (changed === 0 && repo.head) return { ok: true, commit: repo.head, changed: 0, nothing: true };
  const when = Math.floor(Date.now() / 1000);
  const commit = await git.commit({
    fs,
    dir,
    message: opts.message,
    author: { ...opts.author, timestamp: when, timezoneOffset: 0 },
  });
  const res = await git.push({
    fs,
    http: repo.remote.http,
    dir,
    remote: "origin",
    ref: repo.remote.branch,
    remoteRef: repo.remote.branch,
    onAuth: authOf(repo.remote),
  });
  if (!res.ok) return { ok: false, error: res.error ?? "The Git host refused the push.", behind: true };
  return { ok: true, commit, changed, created: !repo.head };
}

export type PullPlan = {
  /** Files to create or overwrite in the project. */
  write: SnapFile[];
  /** Project paths to move to the bin (deleted in Git, untouched in LATO). */
  bin: string[];
  /** Both sides changed the same lines: LATO keeps its text, Git's goes next to it. */
  conflicts: { path: string; copy: string }[];
  /** Merged text files (both sides changed different lines). */
  merged: string[];
  /** Files in the repository LATO can't hold. */
  ignored: { path: string; reason: string }[];
};

/** A name for Git's copy of a clashing file: chapter.tex → chapter.from-git.tex. */
export function conflictCopy(path: string, taken: Set<string>): string {
  const dot = path.lastIndexOf(".");
  const stem = dot > path.lastIndexOf("/") ? path.slice(0, dot) : path;
  const ext = dot > path.lastIndexOf("/") ? path.slice(dot) : "";
  let name = `${stem}.from-git${ext}`;
  for (let i = 2; taken.has(name); i++) name = `${stem}.from-git-${i}${ext}`;
  return name;
}

/**
 * Three-way merge of the branch into the project.
 *   base:    files at the last sync (null when there was none)
 *   remote:  files on the branch now
 *   project: files in LATO now
 */
export function planPull(base: Map<string, Uint8Array> | null, remote: Map<string, Uint8Array>, project: Map<string, SnapFile>): PullPlan {
  const plan: PullPlan = { write: [], bin: [], conflicts: [], merged: [], ignored: [] };
  const taken = new Set([...project.keys(), ...remote.keys()]);
  const asFile = (path: string, bytes: Uint8Array): SnapFile | { problem: string } => {
    const c = checkContent(path, bytes);
    if ("problem" in c) return { problem: c.problem };
    return c.kind === "text" ? { path, kind: "text", text: c.text } : { path, kind: "binary", bytes, mime: c.mime };
  };

  for (const [path, theirs] of remote) {
    if (!managedPath(path)) {
      if (!/(^|\/)\./.test(path)) plan.ignored.push({ path, reason: "file type or name LATO doesn't hold" });
      continue;
    }
    const incoming = asFile(path, theirs);
    if ("problem" in incoming) {
      plan.ignored.push({ path, reason: incoming.problem.replace(/\.$/, "").toLowerCase() });
      continue;
    }
    const mine = project.get(path);
    const mineBytes = mine ? bytesOf(mine) : undefined;
    const was = base?.get(path);
    if (mineBytes && same(mineBytes, theirs)) continue; // already the same
    if (base && was && same(was, theirs)) continue; // only LATO changed it (or nothing did)
    if (!mine) {
      // New in Git, or deleted in LATO while Git changed it: bring it in.
      plan.write.push(incoming);
      continue;
    }
    if (base && was && mineBytes && same(was, mineBytes)) {
      plan.write.push(incoming); // only Git changed it
      continue;
    }
    // Both changed. Text: try a line merge against the common version.
    if (mine.kind === "text" && incoming.kind === "text" && was) {
      const o = new TextDecoder().decode(was).split("\n");
      const blocks = diff3Merge(mine.text.split("\n"), o, incoming.text.split("\n"));
      if (blocks.every((b) => "ok" in b && b.ok)) {
        const text = blocks.flatMap((b) => ("ok" in b && b.ok ? b.ok : [])).join("\n");
        plan.write.push({ path, kind: "text", text });
        plan.merged.push(path);
        continue;
      }
    }
    const copy = conflictCopy(path, taken);
    taken.add(copy);
    plan.write.push(incoming.kind === "text" ? { path: copy, kind: "text", text: incoming.text } : { path: copy, kind: "binary", bytes: incoming.bytes, mime: incoming.mime });
    plan.conflicts.push({ path, copy });
  }

  // Deleted in Git since the last sync: bin it in LATO too, unless LATO changed it.
  if (base) {
    for (const [path, was] of base) {
      if (remote.has(path) || !managedPath(path)) continue;
      const mine = project.get(path);
      if (mine && same(bytesOf(mine), was)) plan.bin.push(path);
    }
  }
  return plan;
}
