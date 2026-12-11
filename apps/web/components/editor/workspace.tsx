"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadFile, saveFile, setEngine } from "@/app/(editor)/projects/[id]/actions";
import type { TexIssue } from "@/lib/tex/log-parser";
import { LogoMark } from "../logo";
import { buttonStyles, cx } from "../ui";
import { Inkwell, type InkwellHandle, type LineMark } from "./inkwell";
import { Lens } from "./lens";

type Props = {
  nonce?: string;
  project: { id: string; name: string; engine: string };
  file: { id: string; path: string; content: string; version: number };
  canEdit: boolean;
  canChangeEngine: boolean;
};

type SaveState = "saved" | "dirty" | "saving" | "error" | "conflict";
type BuildState =
  | { kind: "idle" }
  | { kind: "building" }
  | { kind: "done"; ok: boolean; ms: number; issues: TexIssue[]; log: string }
  | { kind: "failed"; message: string };

const ENGINES = [
  { value: "pdflatex", label: "pdfLaTeX" },
  { value: "xelatex", label: "XeLaTeX" },
  { value: "lualatex", label: "LuaLaTeX" },
];

function b64ToBytes(b64: string) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function Workspace({ nonce, project, file, canEdit, canChangeEngine }: Props) {
  const editor = useRef<InkwellHandle>(null);
  const version = useRef(file.version);
  const savedText = useRef(file.content);
  const currentText = useRef(file.content);
  const saving = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [build, setBuild] = useState<BuildState>({ kind: "idle" });
  const [pdf, setPdf] = useState<Uint8Array | null>(null);
  const [engine, setEngineState] = useState(project.engine);
  const [showLog, setShowLog] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const [mobileTab, setMobileTab] = useState<"source" | "pdf">("source");
  const [split, setSplit] = useState(50);
  const splitBox = useRef<HTMLDivElement>(null);
  const leftPane = useRef<HTMLDivElement>(null);

  // --- Saving ---------------------------------------------------------------

  const save = useCallback(async (): Promise<boolean> => {
    if (!canEdit) return true;
    if (saving.current) await saving.current;
    const text = currentText.current;
    if (text === savedText.current) {
      setSaveState("saved");
      return true;
    }
    setSaveState("saving");
    const run = (async () => {
      const res = await saveFile({ fileId: file.id, content: text, baseVersion: version.current }).catch(() => ({
        ok: false as const,
        error: "You seem to be offline. Your text is kept here; retrying…",
      }));
      if (res.ok) {
        version.current = res.version;
        savedText.current = text;
        setSaveError(null);
        setSaveState(currentText.current === text ? "saved" : "dirty");
        return true;
      }
      if ("conflict" in res && res.conflict) {
        setSaveState("conflict");
        return false;
      }
      setSaveError("error" in res ? res.error : "Couldn't save.");
      setSaveState("error");
      return false;
    })();
    saving.current = run;
    const ok = await run;
    saving.current = null;
    return ok;
  }, [canEdit, file.id]);

  const scheduleSave = useCallback(
    (delay = 1200) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(), delay);
    },
    [save],
  );

  const onChange = useCallback(
    (text: string) => {
      currentText.current = text;
      if (saveState === "conflict") return;
      setSaveState(text === savedText.current ? "saved" : "dirty");
      scheduleSave();
    },
    [saveState, scheduleSave],
  );

  // Retry after an error, every 5 seconds.
  useEffect(() => {
    if (saveState !== "error") return;
    const t = setTimeout(() => void save(), 5000);
    return () => clearTimeout(t);
  }, [saveState, save]);

  // Warn before leaving with unsaved text.
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (currentText.current !== savedText.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, []);

  const resolveConflict = async (choice: "mine" | "theirs") => {
    const latest = await loadFile(file.id);
    if (!latest) return;
    version.current = latest.version;
    if (choice === "theirs") {
      savedText.current = latest.content;
      currentText.current = latest.content;
      editor.current?.setText(latest.content);
      setSaveState("saved");
    } else {
      savedText.current = latest.content;
      setSaveState("dirty");
      await save();
    }
  };

  // --- Building ---------------------------------------------------------------

  const buildingRef = useRef(false);
  const runBuild = useCallback(async () => {
    if (buildingRef.current) return;
    buildingRef.current = true;
    setBuild({ kind: "building" });
    setMobileTab("pdf");
    try {
      if (canEdit && currentText.current !== savedText.current) {
        if (timer.current) clearTimeout(timer.current);
        const ok = await save();
        if (!ok) {
          setBuild({ kind: "failed", message: "Save your changes first (see the message above the editor)." });
          return;
        }
      }
      for (let attempt = 0; attempt < 4; attempt++) {
        const res = await fetch(`/api/projects/${project.id}/compile`, { method: "POST" });
        const body = await res.json().catch(() => ({}));
        if (res.status === 503 && attempt < 3) {
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        if (!res.ok) {
          setBuild({ kind: "failed", message: body.error ?? `Build failed (HTTP ${res.status}).` });
          return;
        }
        if (body.pdf) setPdf(b64ToBytes(body.pdf));
        setBuild({ kind: "done", ok: body.ok, ms: body.ms, issues: body.issues ?? [], log: body.log ?? "" });
        const hasErrors = (body.issues ?? []).some((i: TexIssue) => i.level === "error");
        setPanelOpen(hasErrors || !body.ok);
        return;
      }
    } catch {
      setBuild({ kind: "failed", message: "Couldn't reach the server. Check your connection and try again." });
    } finally {
      buildingRef.current = false;
    }
  }, [canEdit, project.id, save]);

  // Build once on open so the PDF is there straight away.
  useEffect(() => {
    const t = setTimeout(() => void runBuild(), 0);
    return () => clearTimeout(t);
  }, [runBuild]);

  const changeEngine = async (value: string) => {
    setEngineState(value);
    const res = await setEngine({ projectId: project.id, engine: value });
    if (res.ok) void runBuild();
  };

  // --- Split pane -------------------------------------------------------------

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px)");
    const apply = () => {
      if (leftPane.current) leftPane.current.style.flexBasis = mq.matches ? `${split}%` : "";
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [split]);

  const startDrag = (e: React.PointerEvent) => {
    const box = splitBox.current;
    if (!box) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const r = box.getBoundingClientRect();
      setSplit(Math.min(75, Math.max(25, ((ev.clientX - r.left) / r.width) * 100)));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // --- Derived ----------------------------------------------------------------

  const issues = useMemo(() => (build.kind === "done" ? build.issues : []), [build]);
  const marks: LineMark[] = useMemo(
    () =>
      issues
        .filter((i) => i.line && (!i.file || i.file === file.path))
        .map((i) => ({ line: i.line!, level: i.level })),
    [issues, file.path],
  );
  const counts = {
    errors: issues.filter((i) => i.level === "error").length,
    warnings: issues.filter((i) => i.level === "warning").length,
    info: issues.filter((i) => i.level === "info").length,
  };

  const saveLabel: Record<SaveState, string> = {
    saved: "All changes saved",
    dirty: "Unsaved changes",
    saving: "Saving…",
    error: "Not saved, retrying",
    conflict: "Changed elsewhere",
  };

  return (
    <>
      {/* Top bar */}
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-white/50 bg-paper/60 px-3 backdrop-blur-xl sm:px-4">
        <Link href="/projects" className="flex items-center gap-2 rounded-lg p-1 hover:bg-line/50" aria-label="Back to projects">
          <LogoMark className="h-7 w-7" />
        </Link>
        <div className="min-w-0">
          <h1 className="truncate font-display text-lg font-semibold leading-tight">{project.name}</h1>
          <p className="flex items-center gap-1.5 text-xs text-muted" aria-live="polite">
            <span
              aria-hidden="true"
              className={cx(
                "inline-block h-1.5 w-1.5 rounded-full",
                saveState === "saved" && "bg-ok",
                saveState === "dirty" && "bg-muted",
                saveState === "saving" && "animate-pulse bg-ink-soft",
                (saveState === "error" || saveState === "conflict") && "bg-accent",
              )}
            />
            {canEdit ? saveLabel[saveState] : "Read only"} · {file.path}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <label className="hidden items-center gap-2 text-xs text-muted md:flex">
            Engine
            <select
              value={engine}
              onChange={(e) => void changeEngine(e.target.value)}
              disabled={!canChangeEngine || build.kind === "building"}
              className="rounded-lg border border-line-strong bg-surface/80 px-2 py-1.5 text-sm text-ink"
            >
              {ENGINES.map((e) => (
                <option key={e.value} value={e.value}>
                  {e.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => void runBuild()}
            disabled={build.kind === "building"}
            className={cx(buttonStyles.accent, "px-4 py-2")}
            title="Build the PDF (Ctrl + Enter)"
          >
            {build.kind === "building" ? (
              <>
                <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-current border-r-transparent" />
                Forging…
              </>
            ) : (
              <>
                <svg viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor" aria-hidden="true">
                  <path d="M6 4.5v11a.5.5 0 0 0 .77.42l8.5-5.5a.5.5 0 0 0 0-.84l-8.5-5.5A.5.5 0 0 0 6 4.5Z" />
                </svg>
                Forge
              </>
            )}
          </button>
        </div>
      </header>

      {saveState === "conflict" ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 border-b border-accent/20 bg-accent-wash/80 px-4 py-2 text-sm text-accent">
          This file was changed in another tab or by someone else since you opened it.
          <button type="button" className="font-semibold underline" onClick={() => void resolveConflict("theirs")}>
            Load their version
          </button>
          <button type="button" className="font-semibold underline" onClick={() => void resolveConflict("mine")}>
            Keep mine (overwrite)
          </button>
        </div>
      ) : saveError ? (
        <div role="status" className="border-b border-accent/20 bg-accent-wash/60 px-4 py-1.5 text-sm text-accent">
          {saveError}
        </div>
      ) : null}

      {/* Mobile tabs */}
      <div className="flex border-b border-line/70 md:hidden">
        {(["source", "pdf"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setMobileTab(tab)}
            className={cx(
              "flex-1 py-2 text-sm font-medium",
              mobileTab === tab ? "border-b-2 border-accent text-ink" : "text-muted",
            )}
          >
            {tab === "source" ? "Source" : "PDF"}
          </button>
        ))}
      </div>

      {/* Panes */}
      <div ref={splitBox} className="flex min-h-0 flex-1">
        <section
          ref={leftPane}
          aria-label="Inkwell editor"
          className={cx(
            "glass min-w-0 flex-col border-r border-line/70 md:flex md:shrink-0 md:grow-0",
            mobileTab === "source" ? "flex w-full" : "hidden",
          )}
        >
          <div className="min-h-0 flex-1">
            <Inkwell
              ref={editor}
              nonce={nonce}
              initialText={file.content}
              readOnly={!canEdit}
              marks={marks}
              onChange={onChange}
              onSave={() => void save()}
              onBuild={() => void runBuild()}
            />
          </div>
          <IssuesPanel
            build={build}
            counts={counts}
            open={panelOpen}
            onToggle={() => setPanelOpen((o) => !o)}
            showLog={showLog}
            onToggleLog={() => setShowLog((s) => !s)}
            onJump={(line) => editor.current?.jumpTo(line)}
            mainFile={file.path}
          />
        </section>

        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize panes"
          onPointerDown={startDrag}
          className="hidden w-1.5 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-accent/20 md:block"
        />

        <section
          aria-label="Lens PDF preview"
          className={cx("min-w-0 flex-1 flex-col md:flex", mobileTab === "pdf" ? "flex" : "hidden")}
        >
          <Lens pdf={pdf} fileName={`${project.name.replace(/[^\w.-]+/g, "_").slice(0, 60) || "lato"}.pdf`} building={build.kind === "building"} />
        </section>
      </div>
    </>
  );
}

function IssuesPanel({
  build,
  counts,
  open,
  onToggle,
  showLog,
  onToggleLog,
  onJump,
  mainFile,
}: {
  build: BuildState;
  counts: { errors: number; warnings: number; info: number };
  open: boolean;
  onToggle(): void;
  showLog: boolean;
  onToggleLog(): void;
  onJump(line: number): void;
  mainFile: string;
}) {
  const summary =
    build.kind === "idle"
      ? "Not built yet"
      : build.kind === "building"
        ? "Building…"
        : build.kind === "failed"
          ? "Build couldn't run"
          : build.ok && counts.errors === 0
            ? `Built in ${(build.ms / 1000).toFixed(1)} s`
            : build.ok
              ? `Built with errors in ${(build.ms / 1000).toFixed(1)} s`
              : "Build failed";

  return (
    <div className="shrink-0 border-t border-line/70 bg-surface/60">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-4 py-2 text-left text-sm"
      >
        <span className="font-medium text-ink">{summary}</span>
        {build.kind === "done" ? (
          <span className="flex items-center gap-2 text-xs">
            <Badge tone="error" n={counts.errors} label={counts.errors === 1 ? "error" : "errors"} />
            <Badge tone="warning" n={counts.warnings} label={counts.warnings === 1 ? "warning" : "warnings"} />
            <Badge tone="info" n={counts.info} label={counts.info === 1 ? "layout note" : "layout notes"} />
          </span>
        ) : null}
        <span className="ml-auto text-xs text-muted">{open ? "Hide" : "Show"}</span>
      </button>

      {open ? (
        <div className="max-h-64 overflow-auto border-t border-line/60 px-2 py-2">
          {build.kind === "failed" ? <p className="px-2 py-1 text-sm text-accent">{build.message}</p> : null}
          {build.kind === "done" && build.issues.length === 0 ? (
            <p className="px-2 py-1 text-sm text-ok">No problems found. Nicely done.</p>
          ) : null}
          {build.kind === "done" ? (
            <ul className="space-y-1">
              {build.issues.map((issue, i) => {
                const jumpable = issue.line && (!issue.file || issue.file === mainFile);
                return (
                  <li key={i}>
                    <button
                      type="button"
                      disabled={!jumpable}
                      onClick={() => jumpable && onJump(issue.line!)}
                      className="flex w-full gap-3 rounded-lg px-2 py-1.5 text-left text-sm enabled:hover:bg-paper/80"
                    >
                      <span
                        aria-hidden="true"
                        className={cx(
                          "mt-1.5 h-2 w-2 shrink-0 rounded-full",
                          issue.level === "error" && "bg-danger",
                          issue.level === "warning" && "bg-[#c48c14]",
                          issue.level === "info" && "bg-line-strong",
                        )}
                      />
                      <span className="min-w-0">
                        <span className="block text-ink">
                          {issue.line ? (
                            <span className="mr-2 font-mono text-xs text-muted">
                              {issue.file && issue.file !== mainFile ? `${issue.file}:` : "line "}
                              {issue.line}
                            </span>
                          ) : null}
                          {issue.message}
                        </span>
                        {issue.hint ? <span className="block text-xs text-muted">{issue.hint}</span> : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {build.kind === "done" && build.log ? (
            <div className="mt-2 px-2">
              <button type="button" onClick={onToggleLog} className="text-xs font-semibold text-accent hover:underline">
                {showLog ? "Hide raw log" : "Show raw log"}
              </button>
              {showLog ? (
                <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-ink/[0.04] p-3 font-mono text-[11px] leading-5 text-ink-soft">
                  {build.log}
                </pre>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Badge({ tone, n, label }: { tone: "error" | "warning" | "info"; n: number; label: string }) {
  if (n === 0) return null;
  return (
    <span
      className={cx(
        "rounded-full px-2 py-0.5 font-medium",
        tone === "error" && "bg-danger-wash text-danger",
        tone === "warning" && "bg-[#f6ecd3] text-[#7a5a0c]",
        tone === "info" && "bg-line/70 text-muted",
      )}
    >
      {n} {label}
    </span>
  );
}
