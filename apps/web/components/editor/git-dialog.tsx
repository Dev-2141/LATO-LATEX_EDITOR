"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import * as gitAct from "@/app/(editor)/projects/[id]/git-actions";
import type { GitStatus, PullSummary } from "@/app/(editor)/projects/[id]/git-actions";
import { buttonStyles, cx } from "../ui";

const inputClass = "w-full rounded-lg border border-line-strong bg-surface/80 px-2.5 py-1.5 text-sm text-ink placeholder:text-muted/70 focus:border-ink-soft focus:outline-none";

const TOKEN_HELP: Record<string, { url: string; how: string }> = {
  "github.com": { url: "https://github.com/settings/personal-access-tokens/new", how: "a fine-grained token for this repository with Contents: Read and write" },
  "gitlab.com": { url: "https://gitlab.com/-/user_settings/personal_access_tokens", how: "a token with the read_repository and write_repository scopes" },
  "bitbucket.org": { url: "https://bitbucket.org/account/settings/app-passwords/", how: "a repository access token with read and write permission" },
  "codeberg.org": { url: "https://codeberg.org/user/settings/applications", how: "an access token with repository read and write permission" },
};

const ago = (iso: string | null) => {
  if (!iso) return "";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
};

/**
 * Bridges: link the project to a Git repository and push or pull. The token
 * is sent once, stored encrypted, and never shown again.
 */
export function GitDialog({
  projectId,
  beforeSync,
  onPulled,
  onClose,
}: {
  projectId: string;
  /** Saves open edits first, so a push sends what's on screen. */
  beforeSync(): Promise<boolean>;
  onPulled(summary: PullSummary): void;
  onClose(): void;
}) {
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [url, setUrl] = useState("");
  const [branch, setBranch] = useState("main");
  const [token, setToken] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pulled, setPulled] = useState<PullSummary | null>(null);
  const [editing, setEditing] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const s = await gitAct.gitStatus(projectId);
    setStatus(s);
    if (s?.link) {
      setUrl(s.link.url);
      setBranch(s.link.branch);
    }
  }, [projectId]);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, busy]);

  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    setNote(null);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };

  const link = () =>
    run("link", async () => {
      const res = await gitAct.linkGit({ projectId, url, branch });
      if (!res.ok) return setError(res.error);
      setEditing(false);
      setNote(`Linked to ${res.url}.`);
      await load();
    });
  const unlink = () =>
    run("unlink", async () => {
      const res = await gitAct.unlinkGit(projectId);
      if (!res.ok) return setError(res.error);
      setNote("The link is removed. The repository itself is untouched.");
      await load();
    });
  const saveToken = () =>
    run("token", async () => {
      if (!status?.link) return;
      const res = await gitAct.saveGitToken({ host: status.link.host, token });
      setToken("");
      if (!res.ok) return setError(res.error);
      setNote("Token saved, encrypted. LATO won't show it again.");
      await load();
    });
  const forgetToken = () =>
    run("forget", async () => {
      if (!status?.link) return;
      const res = await gitAct.removeGitToken(status.link.host);
      if (!res.ok) return setError(res.error);
      await load();
    });
  const push = () =>
    run("push", async () => {
      if (!(await beforeSync())) return setError("Some changes haven't saved yet. Try again in a moment.");
      const res = await gitAct.gitPush({ projectId, message });
      if (!res.ok) return setError(res.error);
      setMessage("");
      setNote(res.nothing ? "Nothing to push: the branch already matches the project." : `Pushed ${res.changed} change${res.changed === 1 ? "" : "s"} as commit ${res.commit.slice(0, 7)}.`);
      await load();
    });
  const pull = () =>
    run("pull", async () => {
      if (!(await beforeSync())) return setError("Some changes haven't saved yet. Try again in a moment.");
      const res = await gitAct.gitPull(projectId);
      if (!res.ok) return setError(res.error);
      if (res.upToDate) setNote("Already up to date.");
      else {
        setPulled(res);
        onPulled(res);
      }
      await load();
    });

  const s = status;
  const help = s?.link ? TOKEN_HELP[s.link.host] : undefined;
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-ink/30 p-4 backdrop-blur-sm sm:items-center" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="git-heading" className="glass w-full max-w-xl rounded-3xl border border-white/60 bg-paper/95 p-6 shadow-2xl shadow-ink/20 ring-1 ring-line/60">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="git-heading" className="font-display text-2xl font-semibold">
              Git
            </h2>
            <p className="mt-1 text-sm text-muted">Keep this project in step with a repository on {s ? s.hosts.slice(0, 4).join(", ") : "GitHub, GitLab, Bitbucket or Codeberg"}.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-muted hover:bg-line/50" aria-label="Close">
            <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M5 5l10 10M15 5 5 15" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {!s ? (
          <p className="mt-6 text-sm text-muted">Loading…</p>
        ) : !s.configured ? (
          <p className="mt-6 rounded-xl bg-accent-wash px-3 py-2 text-sm text-accent">Git isn&apos;t set up on this LATO yet: whoever runs it needs to set LATO_SECRET_KEY, so tokens can be stored encrypted.</p>
        ) : (
          <div className="mt-5 space-y-5">
            {!s.link || editing ? (
              s.canManage ? (
                <section className="space-y-3">
                  <label className="block text-xs">
                    <span className="mb-1 block font-medium text-ink/80">Repository address</span>
                    <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/you/your-paper" className={inputClass} aria-label="Repository address" />
                  </label>
                  <label className="block text-xs">
                    <span className="mb-1 block font-medium text-ink/80">Branch</span>
                    <input value={branch} onChange={(e) => setBranch(e.target.value)} className={cx(inputClass, "font-mono")} aria-label="Branch" />
                  </label>
                  <p className="text-xs text-muted">Make an empty repository first (or use one you already have). Only HTTPS addresses work.</p>
                  <div className="flex gap-2">
                    <button type="button" className={buttonStyles.primary} disabled={Boolean(busy) || !url.trim()} onClick={() => void link()}>
                      {busy === "link" ? "Linking…" : "Link repository"}
                    </button>
                    {editing ? (
                      <button type="button" className={buttonStyles.ghost} onClick={() => setEditing(false)}>
                        Cancel
                      </button>
                    ) : null}
                  </div>
                </section>
              ) : (
                <p className="text-sm text-muted">This project isn&apos;t linked to Git. Its owner can link it.</p>
              )
            ) : (
              <>
                <section className="rounded-2xl border border-line/70 bg-surface/70 p-4 text-sm" data-testid="git-link">
                  <p className="font-medium">
                    {s.link.provider} · <span className="font-mono text-xs">{s.link.url.replace(/^https?:\/\//, "").replace(/\.git$/, "")}</span> ·{" "}
                    <span className="font-mono text-xs">{s.link.branch}</span>
                  </p>
                  <p className="mt-1 text-xs text-muted">
                    {s.link.lastCommit ? `In step with ${s.link.lastCommit.slice(0, 7)}, ${ago(s.link.lastSyncedAt)}${s.link.lastSyncedBy ? ` by ${s.link.lastSyncedBy}` : ""}.` : "Not pushed or pulled yet."}
                  </p>
                  {s.canManage ? (
                    <div className="mt-2 flex gap-3 text-xs">
                      <button type="button" className="text-accent hover:underline" onClick={() => setEditing(true)}>
                        Change
                      </button>
                      <button type="button" className="text-accent hover:underline" disabled={Boolean(busy)} onClick={() => void unlink()}>
                        Remove link
                      </button>
                    </div>
                  ) : null}
                </section>

                {s.canSync ? (
                  s.hasToken ? (
                    <>
                      <section className="space-y-2">
                        <label className="block text-xs">
                          <span className="mb-1 block font-medium text-ink/80">Commit message</span>
                          <input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Update from LATO" maxLength={2000} className={inputClass} aria-label="Commit message" />
                        </label>
                        <div className="flex flex-wrap gap-2">
                          <button type="button" className={buttonStyles.primary} disabled={Boolean(busy)} onClick={() => void push()}>
                            {busy === "push" ? "Pushing…" : "Push to Git"}
                          </button>
                          <button type="button" className={buttonStyles.ghost} disabled={Boolean(busy)} onClick={() => void pull()}>
                            {busy === "pull" ? "Pulling…" : "Pull from Git"}
                          </button>
                        </div>
                        <p className="text-xs text-muted">
                          Push sends every file in the project. Files in the repository that LATO doesn&apos;t hold (scripts, .gitignore, workflows) are left alone. Pull merges changes line by line; if you and Git changed the
                          same lines, your text stays and Git&apos;s copy is saved beside it as <span className="font-mono">name.from-git.tex</span>.
                        </p>
                      </section>
                      <p className="text-xs text-muted">
                        Your token for {s.link.host} ends in <span className="font-mono">…{s.tokenHint}</span>.{" "}
                        <button type="button" className="text-accent hover:underline" onClick={() => void forgetToken()}>
                          Remove it
                        </button>
                      </p>
                    </>
                  ) : (
                    <section className="space-y-2">
                      <p className="text-sm">
                        To push and pull, add your own access token for {s.link.host}
                        {help ? (
                          <>
                            :{" "}
                            <a href={help.url} target="_blank" rel="noopener noreferrer" className="text-accent underline-offset-2 hover:underline">
                              make {help.how}
                            </a>
                          </>
                        ) : null}
                        . It&apos;s stored encrypted, only for you.
                      </p>
                      <div className="flex gap-2">
                        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" placeholder="Paste the token" className={inputClass} aria-label="Access token" />
                        <button type="button" className={buttonStyles.primary} disabled={Boolean(busy) || token.trim().length < 10} onClick={() => void saveToken()}>
                          Save
                        </button>
                      </div>
                    </section>
                  )
                ) : (
                  <p className="text-sm text-muted">Owners and editors can push and pull.</p>
                )}
              </>
            )}

            {error ? (
              <p role="alert" className="rounded-xl bg-accent-wash px-3 py-2 text-sm text-accent">
                {error}
              </p>
            ) : null}
            {note ? (
              <p role="status" className="rounded-xl bg-ink-soft/10 px-3 py-2 text-sm">
                {note}
              </p>
            ) : null}
            {pulled ? <PullReport summary={pulled} /> : null}
          </div>
        )}
      </div>
    </div>
  );
}

function PullReport({ summary }: { summary: PullSummary }) {
  const rows: Array<[string, string[]]> = [
    ["Added", summary.added],
    ["Updated", summary.updated],
    ["Merged (both sides changed different lines)", summary.merged],
    ["Moved to the bin (deleted in Git)", summary.binned],
  ];
  return (
    <section role="status" className="rounded-2xl border border-line/70 bg-surface/70 p-4 text-sm" data-testid="git-pull-report">
      <p className="font-medium">Pulled commit {summary.commit.slice(0, 7)}.</p>
      <ul className="mt-2 space-y-1 text-xs">
        {rows
          .filter(([, l]) => l.length)
          .map(([k, l]) => (
            <li key={k}>
              <span className="text-muted">{k}:</span> <span className="font-mono">{l.join(", ")}</span>
            </li>
          ))}
        {summary.conflicts.map((c) => (
          <li key={c.path} className="text-accent">
            Both changed the same lines in <span className="font-mono">{c.path}</span>: yours is kept, Git&apos;s is in <span className="font-mono">{c.copy}</span>.
          </li>
        ))}
        {summary.ignored.length ? (
          <li className="text-muted">
            Left in Git only: <span className="font-mono">{summary.ignored.slice(0, 8).map((i) => i.path).join(", ")}</span>
            {summary.ignored.length > 8 ? ` and ${summary.ignored.length - 8} more` : ""}
          </li>
        ) : null}
      </ul>
    </section>
  );
}
