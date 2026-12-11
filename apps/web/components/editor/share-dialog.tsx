"use client";

import { useEffect, useRef, useState } from "react";
import * as live from "@/app/(editor)/projects/[id]/collab-actions";
import type { Invite, Person, Role } from "@/lib/data/collab";
import { buttonStyles, cx } from "../ui";

const ROLE_LABEL: Record<Role, string> = { owner: "Owner", editor: "Editor", commenter: "Commenter", viewer: "Viewer" };
const ROLE_HELP: Record<Exclude<Role, "owner">, string> = {
  editor: "can change files",
  commenter: "can add notes and suggest changes",
  viewer: "can read and download",
};
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

type Props = {
  projectId: string;
  projectName: string;
  onClose(): void;
  /** Called after any change to people or links, so other screens can refresh. */
  onChanged(): void;
  onLeft(): void;
};

export function ShareDialog({ projectId, projectName, onClose, onChanged, onLeft }: Props) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ url: string; what: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);

  // Invite form
  const [mode, setMode] = useState<"email" | "link">("email");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Exclude<Role, "owner">>("editor");
  const [days, setDays] = useState(7);

  const me = people?.find((p) => p.isYou);
  const isOwner = me?.role === "owner";

  const load = async () => {
    const res = await live.loadSharing(projectId);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setPeople(res.people);
    setInvites(res.invites);
  };

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    dialog.current?.querySelector<HTMLElement>("input, select, button")?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const run = async (fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      if (!res.ok) setError(res.error ?? "Something went wrong.");
      return res.ok;
    } finally {
      setBusy(false);
    }
  };

  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreated(null);
    setCopied(false);
    const asLink = mode === "link";
    const res = await live.createInvite({
      projectId,
      role: asLink && role === "editor" ? "viewer" : role,
      email: asLink ? null : email,
      days,
      maxUses: asLink ? 50 : 1,
      accessExpires: asLink,
    });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    setInvites(res.invites);
    setCreated({
      url: res.url,
      what: asLink
        ? `Anyone signed in who opens this link can ${ROLE_HELP[role === "editor" ? "viewer" : role]} until ${day.format(new Date(Date.now() + days * 86_400_000))}. Their access ends then.`
        : `Send this link to ${email}. It works once, only for that email address, for ${days} day${days === 1 ? "" : "s"}.`,
    });
    setEmail("");
    onChanged();
  };

  const copy = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const openInvites = invites.filter((i) => !i.revokedAt && new Date(i.expiresAt) > new Date() && i.uses < i.maxUses);

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-ink/30 p-4 backdrop-blur-sm sm:items-center" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="share-title"
        className="glass w-full max-w-xl rounded-3xl border border-white/60 bg-paper/95 p-6 shadow-2xl shadow-ink/20 ring-1 ring-line/60"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="share-title" className="font-display text-2xl font-semibold">
              Share “{projectName}”
            </h2>
            <p className="mt-1 text-sm text-muted">Everyone here sees the same text live, with each other&apos;s cursors.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-muted hover:bg-line/50" aria-label="Close">
            <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M5 5l10 10M15 5 5 15" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {error ? (
          <p role="alert" className="mt-4 rounded-xl border border-accent/20 bg-accent-wash/70 px-3 py-2 text-sm text-accent">
            {error}
          </p>
        ) : null}

        {isOwner ? (
          <form onSubmit={invite} className="mt-5 space-y-3 rounded-2xl border border-line/70 bg-surface/60 p-4">
            <div className="flex gap-1 rounded-xl bg-line/40 p-1 text-sm" role="tablist" aria-label="How to invite">
              {(["email", "link"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={mode === m}
                  onClick={() => {
                    setMode(m);
                    if (m === "link" && role === "editor") setRole("viewer");
                  }}
                  className={cx("flex-1 rounded-lg px-3 py-1.5 font-medium", mode === m ? "bg-ink-soft text-paper" : "text-muted hover:text-ink")}
                >
                  {m === "email" ? "Invite a person" : "Expiring link"}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-end gap-2">
              {mode === "email" ? (
                <label className="min-w-48 flex-1 text-xs font-medium text-muted">
                  Their email
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@university.edu"
                    autoComplete="off"
                    className="mt-1 block w-full rounded-xl border border-line-strong bg-surface px-3 py-2 text-sm text-ink focus:border-ink-soft focus:outline-none"
                  />
                </label>
              ) : null}
              <label className="text-xs font-medium text-muted">
                Role
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value as Exclude<Role, "owner">)}
                  className="mt-1 block rounded-xl border border-line-strong bg-surface px-2.5 py-2 text-sm text-ink"
                >
                  {(mode === "link" ? (["commenter", "viewer"] as const) : (["editor", "commenter", "viewer"] as const)).map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABEL[r]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs font-medium text-muted">
                {mode === "link" ? "Works for" : "Valid for"}
                <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="mt-1 block rounded-xl border border-line-strong bg-surface px-2.5 py-2 text-sm text-ink">
                  {[1, 7, 30, 90].map((d) => (
                    <option key={d} value={d}>
                      {d === 1 ? "1 day" : `${d} days`}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" disabled={busy} className={cx(buttonStyles.primary, "px-4 py-2")}>
                {mode === "email" ? "Create invite" : "Create link"}
              </button>
            </div>
            <p className="text-xs text-muted">
              {mode === "email"
                ? `The ${ROLE_LABEL[role].toLowerCase()} ${ROLE_HELP[role]}. LATO doesn't send email yet: copy the link and send it yourself.`
                : `People who open the link ${ROLE_HELP[role === "editor" ? "viewer" : role]}; their access ends when the link does.`}
            </p>
            {created ? (
              <div className="rounded-xl border border-ok/30 bg-ok-wash px-3 py-2 text-sm text-ok" role="status">
                <p>{created.what}</p>
                <div className="mt-2 flex items-center gap-2">
                  <input readOnly value={created.url} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1 rounded-lg border border-ok/30 bg-surface px-2 py-1 font-mono text-xs text-ink" />
                  <button type="button" onClick={() => void copy()} className={cx(buttonStyles.ghost, "px-3 py-1 text-xs")}>
                    {copied ? "Copied" : "Copy"}
                  </button>
                </div>
                <p className="mt-1 text-xs">This is the only time the link is shown.</p>
              </div>
            ) : null}
          </form>
        ) : null}

        <h3 className="mt-6 text-xs font-semibold uppercase tracking-[0.14em] text-muted">People</h3>
        {people === null ? (
          <p className="mt-2 text-sm text-muted">Loading…</p>
        ) : (
          <ul className="mt-2 divide-y divide-line/60">
            {people.map((p) => (
              <li key={p.userId} className="flex items-center gap-3 py-2.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-linear-to-br from-accent-strong to-ink-soft text-sm font-semibold text-paper">
                  {p.name.charAt(0).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-ink">
                    {p.name}
                    {p.isYou ? <span className="font-normal text-muted"> (you)</span> : null}
                  </span>
                  <span className="block truncate text-xs text-muted">
                    {p.email ?? ROLE_LABEL[p.role]}
                    {p.expiresAt ? ` · access ends ${day.format(new Date(p.expiresAt))}` : ""}
                  </span>
                </span>
                {isOwner && p.role !== "owner" ? (
                  <>
                    <select
                      aria-label={`Role for ${p.name}`}
                      value={p.role}
                      disabled={busy}
                      onChange={(e) =>
                        void run(() => live.setMemberRole({ projectId, userId: p.userId, role: e.target.value })).then((ok) => {
                          if (ok) {
                            void load();
                            onChanged();
                          }
                        })
                      }
                      className="rounded-lg border border-line-strong bg-surface px-2 py-1 text-sm"
                    >
                      {(["editor", "commenter", "viewer"] as const).map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABEL[r]}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void run(() => live.removeMember({ projectId, userId: p.userId })).then((ok) => {
                          if (ok) {
                            void load();
                            onChanged();
                          }
                        })
                      }
                      className="rounded-lg px-2 py-1 text-xs font-semibold text-accent hover:bg-accent-wash"
                    >
                      Remove
                    </button>
                  </>
                ) : (
                  <span className="rounded-full bg-line/60 px-2.5 py-0.5 text-xs font-medium text-ink-soft">{ROLE_LABEL[p.role]}</span>
                )}
                {p.isYou && p.role !== "owner" ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run(() => live.removeMember({ projectId, userId: p.userId })).then((ok) => ok && onLeft())}
                    className="rounded-lg px-2 py-1 text-xs font-semibold text-accent hover:bg-accent-wash"
                  >
                    Leave
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        {isOwner && openInvites.length ? (
          <>
            <h3 className="mt-6 text-xs font-semibold uppercase tracking-[0.14em] text-muted">Open invites and links</h3>
            <ul className="mt-2 divide-y divide-line/60">
              {openInvites.map((i) => (
                <li key={i.id} className="flex items-center gap-3 py-2 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-ink">{i.email ?? `Link for ${ROLE_LABEL[i.role].toLowerCase()}s`}</span>
                    <span className="block text-xs text-muted">
                      {ROLE_LABEL[i.role]} · {i.email ? "not used yet" : `used ${i.uses} of ${i.maxUses}`} · until {day.format(new Date(i.expiresAt))}
                    </span>
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const res = await live.revokeInvite({ projectId, inviteId: i.id });
                        if (res.ok) {
                          setInvites(res.invites);
                          void load();
                          onChanged();
                        }
                        return res;
                      })
                    }
                    className="rounded-lg px-2 py-1 text-xs font-semibold text-accent hover:bg-accent-wash"
                  >
                    {i.accessExpires ? "End link" : "Cancel"}
                  </button>
                </li>
              ))}
            </ul>
            <p className="mt-1 text-xs text-muted">Ending a link also removes the people who joined through it.</p>
          </>
        ) : null}
      </div>
    </div>
  );
}
