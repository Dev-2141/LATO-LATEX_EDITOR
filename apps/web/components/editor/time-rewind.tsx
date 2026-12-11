"use client";

import { useCallback, useEffect, useState } from "react";
import * as hx from "@/app/(editor)/projects/[id]/history-actions";
import type { Label, Revision, RevisionMeta } from "@/lib/data/history";
import type { FileMeta } from "@/lib/data/project-files";
import { isImagePath } from "@/lib/files/kinds";
import { buttonStyles, cx } from "../ui";
import { DiffView } from "./diff-view";

type Props = {
  projectId: string;
  file: FileMeta | null;
  /** The text in the editor right now (may be ahead of the last save), if loaded. */
  getCurrentText: (fileId: string) => string | null;
  canEdit: boolean;
  isOwner: boolean;
  /** Changes whenever a save lands, so the list refreshes. */
  refreshKey: number;
  /** Called before a restore, so unsaved typing is saved (and kept in history) first. */
  beforeRestore: () => Promise<boolean>;
  onFileRestored: (file: FileMeta, content: string | null, version: number | null) => void;
  onProjectRestored: (labelName: string) => void;
  onClose: () => void;
};

const ACTION: Record<RevisionMeta["action"], string> = {
  create: "Created",
  edit: "Edited",
  rename: "Renamed",
  delete: "Deleted",
  restore: "Brought back from the bin",
  revert: "Restored an earlier version",
};

function when(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const sameDay = d.toDateString() === now.toDateString();
  const yesterday = new Date(now.getTime() - 86_400_000).toDateString() === d.toDateString();
  if (sameDay) return `Today, ${time}`;
  if (yesterday) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" })}, ${time}`;
}

function size(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function TimeRewind(props: Props) {
  const [tab, setTab] = useState<"file" | "labels">("file");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line/70 px-3">
        <svg viewBox="0 0 20 20" className="h-4.5 w-4.5 text-accent" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
          <path d="M3.5 10a6.5 6.5 0 1 0 1.9-4.6M3.5 3.5v3.2h3.2" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M10 6.5V10l2.5 1.5" strokeLinecap="round" />
        </svg>
        <h2 className="font-display text-base font-semibold">Time Rewind</h2>
        <div role="tablist" aria-label="History views" className="ml-3 flex rounded-lg border border-line-strong bg-surface/70 p-0.5 text-xs">
          {(["file", "labels"] as const).map((t) => (
            <button
              key={t}
              role="tab"
              type="button"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={cx("rounded-md px-2.5 py-1 font-medium", tab === t ? "bg-ink-soft text-paper" : "text-ink-soft hover:bg-line/50")}
            >
              {t === "file" ? "This file" : "Labelled versions"}
            </button>
          ))}
        </div>
        <button type="button" onClick={props.onClose} className="ml-auto rounded-lg px-2 py-1 text-sm text-muted hover:bg-line/50" title="Back to the PDF">
          Close
        </button>
      </div>
      {tab === "file" ? <FileHistory {...props} /> : <Labels {...props} />}
    </div>
  );
}

// --- One file's history -------------------------------------------------------

function FileHistory({ projectId, file, getCurrentText, canEdit, refreshKey, beforeRestore, onFileRestored }: Props) {
  const [list, setList] = useState<RevisionMeta[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [detail, setDetail] = useState<{ revision: Revision; before: string | null } | null>(null);
  const [mode, setMode] = useState<"changes" | "now">("changes");
  const [nowText, setNowText] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileId = file?.id ?? null;

  useEffect(() => {
    if (!fileId) return;
    let live = true;
    void hx.fileHistory({ projectId, fileId }).then((r) => live && setList(r));
    return () => {
      live = false;
    };
  }, [projectId, fileId, refreshKey]);

  // A different file: start fresh.
  const [shownFile, setShownFile] = useState(fileId);
  if (shownFile !== fileId) {
    setShownFile(fileId);
    setList(null);
    setSelected(null);
    setDetail(null);
    setConfirm(false);
    setError(null);
  }

  const pick = useCallback(async (id: number) => {
    setSelected(id);
    if (fileId) setNowText(getCurrentText(fileId));
    setConfirm(false);
    setError(null);
    setDetail(null);
    const res = await hx.revisionDetail(id);
    if (res.ok) setDetail({ revision: res.revision, before: res.before });
    else setError(res.error);
  }, [fileId, getCurrentText]);

  const restore = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    if (!(await beforeRestore())) {
      setBusy(false);
      setError("Couldn't save your latest typing first, so nothing was restored.");
      return;
    }
    const res = await hx.restoreRevision(detail.revision.id);
    setBusy(false);
    setConfirm(false);
    if (!res.ok) return setError(res.error);
    onFileRestored(res.file, res.content, res.version);
    setSelected(null);
    setDetail(null);
  };

  if (!file) return <p className="p-6 text-sm text-muted">Open a file to see its history.</p>;

  const newestId = list?.[0]?.id ?? null;
  const rev = detail?.revision ?? null;
  const isText = rev?.kind === "text";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p className="shrink-0 truncate px-4 pt-3 text-xs text-muted">
        History of <span className="font-mono text-ink-soft">{file.path}</span>. A new entry is kept for every 5 minutes of
        editing, and whenever a version is labelled.
      </p>
      <ol aria-label="Versions" className={cx("mt-2 shrink-0 overflow-y-auto border-y border-line/60", selected ? "max-h-[34%]" : "min-h-0 flex-1")}>
        {list === null ? (
          <li className="px-4 py-3 text-sm text-muted">Loading history…</li>
        ) : list.length === 0 ? (
          <li className="px-4 py-3 text-sm text-muted">No history yet for this file.</li>
        ) : (
          list.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => void pick(r.id)}
                aria-current={selected === r.id ? "true" : undefined}
                className={cx(
                  "flex w-full items-center gap-3 border-b border-line/40 px-4 py-2 text-left text-sm hover:bg-line/40",
                  selected === r.id && "bg-accent-wash/70",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cx("h-2 w-2 shrink-0 rounded-full", r.action === "revert" ? "bg-accent" : r.action === "delete" ? "bg-danger" : "bg-ink-soft/60")}
                />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-ink">{when(r.savedAt)}</span>
                  <span className="block truncate text-xs text-muted">
                    {ACTION[r.action]}
                    {r.author ? ` by ${r.author}` : ""}
                    {r.action === "rename" || r.path !== file.path ? ` · ${r.path}` : ""}
                  </span>
                </span>
                <span className="shrink-0 text-xs text-muted">{r.id === newestId ? "Latest" : size(r.size)}</span>
              </button>
            </li>
          ))
        )}
      </ol>

      {selected ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 py-2">
            {isText ? (
              <div className="flex rounded-lg border border-line-strong bg-surface/70 p-0.5 text-xs" role="group" aria-label="Compare">
                <button type="button" aria-pressed={mode === "changes"} onClick={() => setMode("changes")} className={cx("rounded-md px-2 py-1", mode === "changes" ? "bg-ink-soft text-paper" : "text-ink-soft")}>
                  What changed here
                </button>
                <button type="button" aria-pressed={mode === "now"} onClick={() => {
                    if (fileId) setNowText(getCurrentText(fileId));
                    setMode("now");
                  }} className={cx("rounded-md px-2 py-1", mode === "now" ? "bg-ink-soft text-paper" : "text-ink-soft")}>
                  Compare with now
                </button>
              </div>
            ) : null}
            {canEdit && rev && rev.action !== "delete" ? (
              confirm ? (
                <span className="ml-auto flex items-center gap-2 text-xs text-ink-soft">
                  Restore this version? Your current text stays in history.
                  <button type="button" disabled={busy} onClick={() => void restore()} className={cx(buttonStyles.accent, "px-3 py-1.5 text-xs")}>
                    {busy ? "Restoring…" : "Yes, restore"}
                  </button>
                  <button type="button" onClick={() => setConfirm(false)} className="text-xs font-semibold text-muted">
                    Cancel
                  </button>
                </span>
              ) : (
                <button type="button" onClick={() => setConfirm(true)} disabled={!detail} className={cx(buttonStyles.ghost, "ml-auto px-3 py-1.5 text-xs")}>
                  Restore this version
                </button>
              )
            ) : null}
          </div>
          {error ? <p role="alert" className="px-4 pb-2 text-sm text-accent">{error}</p> : null}
          <div className="min-h-0 flex-1 overflow-y-auto pb-4">
            {!detail ? (
              error ? null : <p className="px-4 py-3 text-sm text-muted">Loading…</p>
            ) : !isText ? (
              <BinaryRevision projectId={projectId} revision={detail.revision} />
            ) : mode === "changes" ? (
              <DiffView
                before={detail.before ?? ""}
                after={rev!.content ?? ""}
                emptyNote={rev!.action === "rename" ? "Only the name changed." : "The text didn't change in this step."}
              />
            ) : (
              <DiffView before={rev!.content ?? ""} after={nowText ?? ""} emptyNote="This version is the same as the text now." />
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function BinaryRevision({ projectId, revision }: { projectId: string; revision: Revision }) {
  return (
    <div className="px-4 py-3 text-sm text-ink-soft">
      <p>
        {revision.path} · {size(revision.size)}
      </p>
      {isImagePath(revision.path) ? (
        <p className="mt-1 text-xs text-muted">Restoring brings back this exact image. Images are compared by their contents, not shown side by side.</p>
      ) : null}
      <p className="mt-1 font-mono text-[11px] text-muted" title="Content fingerprint (SHA-256)">
        {revision.blobSha?.slice(0, 16)}… in project {projectId.slice(0, 8)}
      </p>
    </div>
  );
}

// --- Labelled versions ----------------------------------------------------------

function Labels({ projectId, canEdit, isOwner, beforeRestore, onProjectRestored }: Props) {
  const [labels, setLabels] = useState<Label[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void hx.listLabels(projectId).then((l) => live && setLabels(l));
    return () => {
      live = false;
    };
  }, [projectId]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy("new");
    if (!(await beforeRestore())) {
      setBusy(null);
      return setError("Couldn't save your latest typing, so the label wasn't added.");
    }
    const res = await hx.createLabel({ projectId, name });
    setBusy(null);
    if (!res.ok) return setError(res.error);
    setLabels(res.labels);
    setName("");
  };

  const restore = async (label: Label) => {
    setError(null);
    setBusy(label.id);
    if (!(await beforeRestore())) {
      setBusy(null);
      return setError("Couldn't save your latest typing first, so nothing was restored.");
    }
    const res = await hx.restoreLabel(label.id);
    setBusy(null);
    setConfirm(null);
    if (!res.ok) return setError(res.error);
    onProjectRestored(label.name);
  };

  const remove = async (label: Label) => {
    setError(null);
    setBusy(label.id);
    const res = await hx.deleteLabel(label.id);
    setBusy(null);
    if (!res.ok) return setError(res.error);
    setLabels((ls) => ls?.filter((l) => l.id !== label.id) ?? null);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {canEdit ? (
        <form onSubmit={(e) => void save(e)} className="flex shrink-0 gap-2 border-b border-line/60 px-4 py-3">
          <label htmlFor="label-name" className="sr-only">
            Name this version
          </label>
          <input
            id="label-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            placeholder="Name this version, e.g. Sent to supervisor"
            className="min-w-0 flex-1 rounded-lg border border-line-strong bg-surface/90 px-3 py-1.5 text-sm text-ink placeholder:text-muted/70 focus:border-ink-soft focus:outline-none"
          />
          <button type="submit" disabled={busy === "new" || !name.trim()} className={cx(buttonStyles.primary, "px-3 py-1.5 text-sm")}>
            {busy === "new" ? "Saving…" : "Label"}
          </button>
        </form>
      ) : null}
      {error ? <p role="alert" className="px-4 pt-2 text-sm text-accent">{error}</p> : null}
      <ul className="min-h-0 flex-1 overflow-y-auto px-3 py-2" aria-label="Labelled versions">
        {labels === null ? (
          <li className="px-1 py-2 text-sm text-muted">Loading…</li>
        ) : labels.length === 0 ? (
          <li className="px-1 py-4 text-sm text-muted">
            No labelled versions yet. Label the project before sending it to someone, so you can always get back to exactly
            what they saw.
          </li>
        ) : (
          labels.map((l) => (
            <li key={l.id} className="mb-2 rounded-xl border border-line/80 bg-surface/70 px-3 py-2.5">
              <div className="flex items-start gap-2">
                <span className="mt-0.5 rounded-md bg-accent-wash px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-accent">Label</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-ink">{l.name}</p>
                  <p className="text-xs text-muted">
                    {when(l.createdAt)}
                    {l.author ? ` · ${l.author}` : ""} · {l.fileCount} file{l.fileCount === 1 ? "" : "s"} · main {l.mainFile}
                  </p>
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                <a href={`/api/projects/${projectId}/zip?label=${l.id}`} className={cx(buttonStyles.ghost, "px-2.5 py-1 text-xs")} download>
                  Download .zip
                </a>
                {canEdit ? (
                  confirm === l.id ? (
                    <span className="flex flex-wrap items-center gap-2 text-ink-soft">
                      Restore every file to this version? Today&apos;s work stays in history.
                      <button type="button" disabled={busy === l.id} onClick={() => void restore(l)} className={cx(buttonStyles.accent, "px-2.5 py-1 text-xs")}>
                        {busy === l.id ? "Restoring…" : "Yes, restore project"}
                      </button>
                      <button type="button" onClick={() => setConfirm(null)} className="font-semibold text-muted">
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button type="button" onClick={() => setConfirm(l.id)} className={cx(buttonStyles.ghost, "px-2.5 py-1 text-xs")}>
                      Restore project
                    </button>
                  )
                ) : null}
                {isOwner && confirm !== l.id ? (
                  <button type="button" disabled={busy === l.id} onClick={() => void remove(l)} className="ml-auto font-semibold text-muted hover:text-accent">
                    Remove label
                  </button>
                ) : null}
              </div>
            </li>
          ))
        )}
      </ul>
      <div className="shrink-0 border-t border-line/60 px-4 py-2.5 text-xs text-muted">
        <a href={`/api/projects/${projectId}/zip`} className="font-semibold text-accent hover:underline" download>
          Download the project as it is now (.zip)
        </a>
      </div>
    </div>
  );
}
