"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as act from "@/app/(editor)/projects/[id]/actions";
import type { FileMeta } from "@/lib/data/project-files";
import { extensionOf, isImagePath, parentFolders } from "@/lib/files/kinds";
import { bibKeys } from "@/lib/tex/bib-keys";
import type { TexIssue } from "@/lib/tex/log-parser";
import { LogoMark } from "../logo";
import { buttonStyles, cx } from "../ui";
import { Binder, type BinderFile, type BinnedItem } from "./binder";
import { Inkwell, type CompletionData, type InkwellHandle, type LineMark } from "./inkwell";
import { Lens } from "./lens";
import { TimeRewind } from "./time-rewind";

type Props = {
  nonce?: string;
  project: { id: string; name: string; engine: string; mainFile: string };
  files: FileMeta[];
  /** Text already loaded on the server: the main file and .bib files. */
  texts: Record<string, { content: string; version: number }>;
  canEdit: boolean;
  isOwner: boolean;
};

type SaveState = "saved" | "dirty" | "saving" | "error" | "conflict";
type BuildState =
  | { kind: "idle" }
  | { kind: "building" }
  | { kind: "done"; ok: boolean; ms: number; issues: TexIssue[]; log: string }
  | { kind: "failed"; message: string };

type Doc = { saved: string; current: string; version: number };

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

const OFFLINE = "You seem to be offline. Your text is kept here; retrying…";

export function Workspace({ nonce, project, files: initialFiles, texts, canEdit, isOwner }: Props) {
  const editor = useRef<InkwellHandle>(null);
  const docs = useRef(new Map<string, Doc>(Object.entries(texts).map(([id, t]) => [id, { saved: t.content, current: t.content, version: t.version }])));
  const savingRef = useRef(new Map<string, Promise<boolean>>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const [files, setFiles] = useState<FileMeta[]>(initialFiles);
  const [mainFile, setMainFile] = useState(project.mainFile);
  const [activeId, setActiveId] = useState<string | null>(() => initialFiles.find((f) => f.path === project.mainFile)?.id ?? null);
  const [extraFolders, setExtraFolders] = useState<string[]>([]);
  const [states, setStates] = useState<Record<string, SaveState>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [build, setBuild] = useState<BuildState>({ kind: "idle" });
  const [pdf, setPdf] = useState<Uint8Array | null>(null);
  const [engine, setEngineState] = useState(project.engine);
  const [showLog, setShowLog] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const [mobileTab, setMobileTab] = useState<"files" | "source" | "pdf">("source");
  const [binderOpen, setBinderOpen] = useState(true);
  const [split, setSplit] = useState(50);
  const [bin, setBin] = useState<BinnedItem[] | null>(null);
  const [uploading, setUploading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [bibTick, setBibTick] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyTick, setHistoryTick] = useState(0);
  const splitBox = useRef<HTMLDivElement>(null);
  const leftPane = useRef<HTMLDivElement>(null);

  const activeIdRef = useRef(activeId);
  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  const active = files.find((f) => f.id === activeId) ?? null;
  const setState = useCallback((id: string, st: SaveState) => setStates((s) => (s[id] === st ? s : { ...s, [id]: st })), []);

  // --- Saving ---------------------------------------------------------------

  const save = useCallback(
    async (id: string): Promise<boolean> => {
      if (!canEdit) return true;
      const pending = savingRef.current.get(id);
      if (pending) await pending;
      const doc = docs.current.get(id);
      if (!doc) return true;
      const text = doc.current;
      if (text === doc.saved) {
        setState(id, "saved");
        return true;
      }
      setState(id, "saving");
      const run = (async () => {
        const res = await act
          .saveFile({ fileId: id, content: text, baseVersion: doc.version })
          .catch(() => ({ ok: false as const, error: OFFLINE }));
        if (res.ok) {
          doc.version = res.version;
          doc.saved = text;
          setSaveError(null);
          setHistoryTick((n) => n + 1);
          setState(id, doc.current === text ? "saved" : "dirty");
          return true;
        }
        if ("conflict" in res && res.conflict) {
          setState(id, "conflict");
          return false;
        }
        setSaveError("error" in res ? res.error : "Couldn't save.");
        setState(id, "error");
        return false;
      })();
      savingRef.current.set(id, run);
      const ok = await run;
      savingRef.current.delete(id);
      return ok;
    },
    [canEdit, setState],
  );

  const scheduleSave = useCallback(
    (id: string, delay = 1200) => {
      const t = timers.current.get(id);
      if (t) clearTimeout(t);
      timers.current.set(id, setTimeout(() => void save(id), delay));
    },
    [save],
  );

  const saveAll = useCallback(async () => {
    for (const t of timers.current.values()) clearTimeout(t);
    timers.current.clear();
    const ids = [...docs.current.entries()].filter(([, d]) => d.current !== d.saved).map(([id]) => id);
    const results = await Promise.all(ids.map((id) => save(id)));
    return results.every(Boolean);
  }, [save]);

  const onChange = useCallback(
    (text: string) => {
      const id = activeIdRef.current;
      if (!id) return;
      const doc = docs.current.get(id);
      if (!doc) return;
      doc.current = text;
      if (states[id] === "conflict") return;
      setState(id, text === doc.saved ? "saved" : "dirty");
      scheduleSave(id);
      const f = files.find((x) => x.id === id);
      if (f && extensionOf(f.path) === "bib") setBibTick((n) => n + 1);
    },
    [files, scheduleSave, setState, states],
  );

  // Retry failed saves every 5 seconds.
  useEffect(() => {
    const failed = Object.entries(states).filter(([, st]) => st === "error").map(([id]) => id);
    if (failed.length === 0) return;
    const t = setTimeout(() => failed.forEach((id) => void save(id)), 5000);
    return () => clearTimeout(t);
  }, [states, save]);

  // Warn before leaving with unsaved text.
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      for (const d of docs.current.values()) if (d.current !== d.saved) return e.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, []);

  const resolveConflict = async (choice: "mine" | "theirs") => {
    const id = activeId;
    if (!id) return;
    const doc = docs.current.get(id);
    const latest = await act.loadFile(id);
    if (!latest || !doc) return;
    doc.version = latest.version;
    if (choice === "theirs") {
      doc.saved = latest.content;
      doc.current = latest.content;
      editor.current?.setText(latest.content);
      setState(id, "saved");
    } else {
      doc.saved = latest.content;
      setState(id, "dirty");
      await save(id);
    }
  };

  // --- Opening files ----------------------------------------------------------

  const openFile = useCallback(
    async (file: { id: string; kind: string }, line?: number) => {
      setMobileTab("source");
      if (file.kind === "text" && !docs.current.has(file.id)) {
        const loaded = await act.loadFile(file.id);
        if (!loaded) {
          setToast("Couldn't open that file. It may have been deleted.");
          return;
        }
        docs.current.set(file.id, { saved: loaded.content, current: loaded.content, version: loaded.version });
      }
      // Save the file we're leaving straight away.
      const leaving = activeIdRef.current;
      if (leaving && leaving !== file.id) {
        const d = docs.current.get(leaving);
        if (d && d.current !== d.saved) void save(leaving);
      }
      setActiveId(file.id);
      activeIdRef.current = file.id;
      if (file.kind === "text") {
        editor.current?.open(file.id, docs.current.get(file.id)!.current);
        if (line) setTimeout(() => editor.current?.jumpTo(line), 0);
      }
    },
    [save],
  );

  // Show the main file once the editor exists.
  useEffect(() => {
    const first = initialFiles.find((f) => f.path === project.mainFile);
    if (first) editor.current?.open(first.id, docs.current.get(first.id)?.current ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- Time Rewind ------------------------------------------------------------

  const onFileRestored = useCallback(
    (file: FileMeta, content: string | null, version: number | null) => {
      setFiles((fs) => (fs.some((f) => f.id === file.id) ? fs.map((f) => (f.id === file.id ? file : f)) : [...fs, file]));
      if (content !== null && version !== null) {
        docs.current.set(file.id, { saved: content, current: content, version });
        setState(file.id, "saved");
      }
      const wasActive = activeIdRef.current === file.id;
      setActiveId(file.id);
      activeIdRef.current = file.id;
      if (file.kind === "text" && content !== null) {
        // Same file on screen: replace its text in place, so Ctrl+Z can undo the restore.
        if (wasActive) editor.current?.setText(content);
        else {
          editor.current?.forget(file.id);
          editor.current?.open(file.id, content);
        }
      }
      setHistoryTick((n) => n + 1);
      setBin(null);
      setToast(`Restored ${file.path}. The text you replaced is still in its history.`);
    },
    [setState],
  );

  const getCurrentText = useCallback((fileId: string) => docs.current.get(fileId)?.current ?? null, []);

  const onProjectRestored = useCallback((labelName: string) => {
    try {
      sessionStorage.setItem("lato-toast", `Restored the whole project to "${labelName}". Everything before the restore is still in history.`);
    } catch {
      /* storage blocked: skip the note */
    }
    window.location.reload();
  }, []);

  // A note left by a whole-project restore just before the page reloaded.
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        const note = sessionStorage.getItem("lato-toast");
        if (note) {
          sessionStorage.removeItem("lato-toast");
          setToast(note);
        }
      } catch {
        /* storage blocked */
      }
    }, 0);
    return () => clearTimeout(t);
  }, []);

  // --- Building ---------------------------------------------------------------

  const buildingRef = useRef(false);
  const runBuild = useCallback(async () => {
    if (buildingRef.current) return;
    buildingRef.current = true;
    setBuild({ kind: "building" });
    setMobileTab("pdf");
    try {
      if (canEdit && !(await saveAll())) {
        setBuild({ kind: "failed", message: "Save your changes first (see the message above the editor)." });
        return;
      }
      for (let attempt = 0; attempt < 4; attempt++) {
        const res = await fetch(`/api/projects/${project.id}/compile`, { method: "POST" });
        const body = await res.json().catch(() => ({}));
        if (res.status === 503 && attempt < 3) {
          await new Promise((r) => setTimeout(r, 2000));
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
  }, [canEdit, project.id, saveAll]);

  // Build once on open so the PDF is there straight away.
  useEffect(() => {
    const t = setTimeout(() => void runBuild(), 0);
    return () => clearTimeout(t);
  }, [runBuild]);

  const changeEngine = async (value: string) => {
    setEngineState(value);
    const res = await act.setEngine({ projectId: project.id, engine: value });
    if (res.ok) void runBuild();
  };

  // --- File operations (each returns an error message or null) ---------------

  const refreshFiles = useCallback(async () => {
    const res = await act.listProjectFiles(project.id);
    if (res) {
      setFiles(res.files);
      setMainFile(res.mainFile);
    }
  }, [project.id]);

  const createFile = async (path: string) => {
    const res = await act.createFile({ projectId: project.id, path });
    if (!res.ok) return res.error;
    docs.current.set(res.file.id, { saved: "", current: "", version: res.file.version });
    const loaded = await act.loadFile(res.file.id);
    if (loaded) docs.current.set(res.file.id, { saved: loaded.content, current: loaded.content, version: loaded.version });
    setFiles((fs) => [...fs, res.file]);
    setExtraFolders((xs) => xs.filter((x) => !parentFolders(path).includes(x)));
    await openFile(res.file);
    return null;
  };

  const createFolder = async (path: string) => {
    if (files.some((f) => f.path.startsWith(`${path}/`)) || extraFolders.includes(path)) return "That folder already exists.";
    setExtraFolders((xs) => [...xs, path]);
    return null;
  };

  const renameFile = async (file: BinderFile, path: string) => {
    const res = await act.renameFile({ fileId: file.id, path });
    if (!res.ok) return res.error;
    setFiles((fs) => fs.map((f) => (f.id === file.id ? res.file : f)));
    if (file.path === mainFile) setMainFile(path);
    setExtraFolders((xs) => xs.filter((x) => !parentFolders(path).includes(x)));
    return null;
  };

  const renameFolder = async (from: string, to: string) => {
    const hasFiles = files.some((f) => f.path.startsWith(`${from}/`));
    if (hasFiles) {
      const res = await act.renameFolder({ projectId: project.id, from, to });
      if (!res.ok) return res.error;
      await refreshFiles();
    }
    setExtraFolders((xs) => xs.map((x) => (x === from ? to : x.startsWith(`${from}/`) ? to + x.slice(from.length) : x)));
    return null;
  };

  const deleteFile = async (file: BinderFile) => {
    if (docs.current.has(file.id)) await save(file.id);
    const res = await act.binFile(file.id);
    if (!res.ok) return res.error;
    setFiles((fs) => fs.filter((f) => f.id !== file.id));
    docs.current.delete(file.id);
    editor.current?.forget(file.id);
    setBin(null);
    if (activeId === file.id) {
      const main = files.find((f) => f.path === mainFile);
      if (main) await openFile(main);
    }
    return null;
  };

  const deleteFolder = async (folder: string) => {
    if (mainFile.startsWith(`${folder}/`)) return "This folder holds the main file. Choose another main file first.";
    await saveAll();
    const res = await act.binFolder({ projectId: project.id, folder });
    if (!res.ok) return res.error;
    setExtraFolders((xs) => xs.filter((x) => x !== folder && !x.startsWith(`${folder}/`)));
    const gone = files.filter((f) => f.path.startsWith(`${folder}/`));
    for (const f of gone) {
      docs.current.delete(f.id);
      editor.current?.forget(f.id);
    }
    setFiles((fs) => fs.filter((f) => !f.path.startsWith(`${folder}/`)));
    setBin(null);
    if (gone.some((f) => f.id === activeId)) {
      const main = files.find((f) => f.path === mainFile);
      if (main) await openFile(main);
    }
    return null;
  };

  const chooseMain = async (path: string) => {
    const res = await act.setMainFile({ projectId: project.id, path });
    if (!res.ok) return res.error;
    setMainFile(path);
    void runBuild();
    return null;
  };

  const loadBin = async () => {
    setBin(null);
    setBin(await act.listBin(project.id));
  };

  const restore = async (item: BinnedItem) => {
    const res = await act.restoreFile(item.id);
    if (!res.ok) return res.error;
    setFiles((fs) => [...fs, res.file]);
    setBin((b) => (b ? b.filter((x) => x.id !== item.id) : b));
    return null;
  };

  const upload = async (picked: File[], folder: string) => {
    setUploading(true);
    try {
      const form = new FormData();
      form.set("folder", folder);
      for (const f of picked) form.append("files", f, f.name);
      const res = await fetch(`/api/upload/${project.id}`, { method: "POST", body: form });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setToast(body.error ?? `Upload failed (HTTP ${res.status}).`);
        return;
      }
      const results = (body.results ?? []) as (
        | { name: string; ok: true; file: FileMeta; replaced: boolean }
        | { name: string; ok: false; error: string }
      )[];
      const added = results.filter((r): r is { name: string; ok: true; file: FileMeta; replaced: boolean } => r.ok);
      setFiles((fs) => {
        const byId = new Map(fs.map((f) => [f.id, f]));
        for (const r of added) byId.set(r.file.id, r.file);
        return [...byId.values()];
      });
      for (const r of added) {
        if (r.replaced && docs.current.has(r.file.id)) {
          docs.current.delete(r.file.id);
          editor.current?.forget(r.file.id);
        }
        if (extensionOf(r.file.path) === "bib") {
          const loaded = await act.loadFile(r.file.id);
          if (loaded) docs.current.set(r.file.id, { saved: loaded.content, current: loaded.content, version: loaded.version });
          setBibTick((n) => n + 1);
        }
      }
      if (folder) setExtraFolders((xs) => xs.filter((x) => x !== folder && !folder.startsWith(`${x}/`)));
      const failed = results.filter((r) => !r.ok) as { name: string; error: string }[];
      setToast(
        failed.length
          ? `${added.length ? `${added.length} uploaded. ` : ""}Not added: ${failed.map((f) => `${f.name}: ${f.error.replace(/\.$/, "")}`).join("; ")}.`
          : `${added.length} file${added.length === 1 ? "" : "s"} uploaded.`,
      );
      if (added.length === 1 && !added[0].replaced) void openFile(added[0].file);
    } catch {
      setToast("Upload failed. Check your connection and try again.");
    } finally {
      setUploading(false);
    }
  };

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 7000);
    return () => clearTimeout(t);
  }, [toast]);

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
        .filter((i) => i.line && active && (i.file ? i.file === active.path : active.path === mainFile))
        .map((i) => ({ line: i.line!, level: i.level })),
    [issues, active, mainFile],
  );
  const counts = {
    errors: issues.filter((i) => i.level === "error").length,
    warnings: issues.filter((i) => i.level === "warning").length,
    info: issues.filter((i) => i.level === "info").length,
  };

  // Citation keys from the project's .bib files, refreshed shortly after edits.
  const [citeKeys, setCiteKeys] = useState<CompletionData["citeKeys"]>([]);
  useEffect(() => {
    const t = setTimeout(() => {
      const keys = new Map<string, { key: string; detail?: string }>();
      for (const f of files) {
        if (extensionOf(f.path) !== "bib") continue;
        const d = docs.current.get(f.id);
        if (d) for (const k of bibKeys(d.current)) keys.set(k.key, k);
      }
      setCiteKeys([...keys.values()]);
    }, 300);
    return () => clearTimeout(t);
  }, [files, bibTick]);

  const completions: CompletionData = useMemo(
    () => ({
      citeKeys,
      texFiles: files.filter((f) => f.path.endsWith(".tex") && f.path !== mainFile).map((f) => f.path),
      imageFiles: files.filter((f) => f.kind === "binary" && /\.(png|jpe?g|pdf)$/i.test(f.path)).map((f) => f.path),
      bibFiles: files.filter((f) => extensionOf(f.path) === "bib").map((f) => f.path),
    }),
    [files, mainFile, citeKeys],
  );

  const jumpToIssue = (issue: TexIssue) => {
    if (!issue.line) return;
    const target = issue.file ? files.find((f) => f.path === issue.file) : files.find((f) => f.path === mainFile);
    if (!target || target.kind !== "text") return;
    if (target.id === activeId) editor.current?.jumpTo(issue.line);
    else void openFile(target, issue.line);
  };

  const activeState: SaveState = (activeId && states[activeId]) || "saved";
  const dirty = useMemo(
    () => new Set(Object.entries(states).filter(([, st]) => st !== "saved").map(([id]) => id)),
    [states],
  );
  const otherUnsaved = [...dirty].filter((id) => id !== activeId).length;

  const saveLabel: Record<SaveState, string> = {
    saved: "All changes saved",
    dirty: "Unsaved changes",
    saving: "Saving…",
    error: "Not saved, retrying",
    conflict: "Changed elsewhere",
  };

  const texFiles = files.filter((f) => f.kind === "text" && f.path.endsWith(".tex")).map((f) => f.path).sort();
  const downloadUrl = (f: BinderFile) => `/api/projects/${project.id}/files/${f.id}?download=1`;

  return (
    <>
      {/* Top bar */}
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-white/50 bg-paper/60 px-3 backdrop-blur-xl sm:px-4">
        <Link href="/projects" className="flex items-center gap-2 rounded-lg p-1 hover:bg-line/50" aria-label="Back to projects">
          <LogoMark className="h-7 w-7" />
        </Link>
        <button
          type="button"
          onClick={() => setBinderOpen((o) => !o)}
          aria-pressed={binderOpen}
          title={binderOpen ? "Hide files" : "Show files"}
          className="hidden rounded-lg p-1.5 text-ink-soft hover:bg-line/50 md:block"
        >
          <svg viewBox="0 0 20 20" className="h-4.5 w-4.5" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <rect x="2.5" y="3.5" width="15" height="13" rx="2" />
            <path d="M7.5 3.5v13" />
          </svg>
        </button>
        <div className="min-w-0">
          <h1 className="truncate font-display text-lg font-semibold leading-tight">{project.name}</h1>
          <p className="flex items-center gap-1.5 text-xs text-muted" aria-live="polite">
            <span
              aria-hidden="true"
              className={cx(
                "inline-block h-1.5 w-1.5 rounded-full",
                activeState === "saved" && "bg-ok",
                activeState === "dirty" && "bg-muted",
                activeState === "saving" && "animate-pulse bg-ink-soft",
                (activeState === "error" || activeState === "conflict") && "bg-accent",
              )}
            />
            <span className="truncate">
              {canEdit ? saveLabel[activeState] : "Read only"}
              {otherUnsaved ? ` (+${otherUnsaved} other file${otherUnsaved === 1 ? "" : "s"} saving)` : ""} ·{" "}
              {active?.path ?? "no file open"}
            </span>
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <label className="hidden items-center gap-2 text-xs text-muted lg:flex">
            Main file
            <select
              value={mainFile}
              onChange={(e) => void chooseMain(e.target.value).then((err) => err && setToast(err))}
              disabled={!isOwner || build.kind === "building"}
              className="max-w-44 rounded-lg border border-line-strong bg-surface/80 px-2 py-1.5 text-sm text-ink"
            >
              {texFiles.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <label className="hidden items-center gap-2 text-xs text-muted md:flex">
            Engine
            <select
              value={engine}
              onChange={(e) => void changeEngine(e.target.value)}
              disabled={!isOwner || build.kind === "building"}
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
            onClick={() => {
              setHistoryOpen((o) => !o);
              setMobileTab("pdf");
            }}
            aria-pressed={historyOpen}
            title="Time Rewind: file history and labelled versions"
            className={cx(buttonStyles.ghost, "px-3 py-2", historyOpen && "border-accent/40 bg-accent-wash/70 text-accent")}
          >
            <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
              <path d="M3.5 10a6.5 6.5 0 1 0 1.9-4.6M3.5 3.5v3.2h3.2" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M10 6.5V10l2.5 1.5" strokeLinecap="round" />
            </svg>
            <span className="hidden sm:inline">History</span>
          </button>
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

      {activeState === "conflict" ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 border-b border-accent/20 bg-accent-wash/80 px-4 py-2 text-sm text-accent">
          {active?.path} was changed in another tab or by someone else since you opened it.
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

      {toast ? (
        <div role="status" className="flex items-start gap-3 border-b border-line/70 bg-surface/90 px-4 py-1.5 text-sm text-ink-soft">
          <span className="min-w-0 flex-1">{toast}</span>
          <button type="button" className="text-xs font-semibold text-accent" onClick={() => setToast(null)}>
            Dismiss
          </button>
        </div>
      ) : null}

      {/* Mobile tabs */}
      <div className="flex border-b border-line/70 md:hidden">
        {(["files", "source", "pdf"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setMobileTab(tab)}
            className={cx(
              "flex-1 py-2 text-sm font-medium",
              mobileTab === tab ? "border-b-2 border-accent text-ink" : "text-muted",
            )}
          >
            {tab === "files" ? "Files" : tab === "source" ? "Source" : "PDF"}
          </button>
        ))}
      </div>

      {/* Panes */}
      <div className="flex min-h-0 flex-1">
        <aside
          aria-label="Binder"
          className={cx(
            "glass min-h-0 shrink-0 border-r border-line/70 md:w-60 lg:w-64",
            mobileTab === "files" ? "flex w-full flex-col" : "hidden",
            binderOpen ? "md:flex md:flex-col" : "md:hidden",
          )}
        >
          <Binder
            files={files}
            extraFolders={extraFolders}
            activeId={activeId}
            mainFile={mainFile}
            dirty={dirty}
            canEdit={canEdit}
            isOwner={isOwner}
            uploading={uploading}
            bin={bin}
            onOpen={(f) => void openFile(f)}
            downloadUrl={downloadUrl}
            onCreateFile={createFile}
            onCreateFolder={createFolder}
            onRenameFile={renameFile}
            onRenameFolder={renameFolder}
            onDeleteFile={deleteFile}
            onDeleteFolder={deleteFolder}
            onSetMain={chooseMain}
            onUpload={(fs, folder) => void upload(fs, folder)}
            onShowBin={() => void loadBin()}
            onRestore={restore}
          />
        </aside>

        <div ref={splitBox} className={cx("min-h-0 min-w-0 flex-1", mobileTab === "files" ? "hidden md:flex" : "flex")}>
          <section
            ref={leftPane}
            aria-label="Inkwell editor"
            className={cx(
              "glass min-w-0 flex-col border-r border-line/70 md:flex md:shrink-0 md:grow-0",
              mobileTab === "source" ? "flex w-full" : "hidden",
            )}
          >
            <div className={cx("min-h-0 flex-1", active?.kind === "binary" && "hidden")}>
              <Inkwell
                ref={editor}
                nonce={nonce}
                readOnly={!canEdit}
                marks={marks}
                completions={completions}
                onChange={onChange}
                onSave={() => activeId && void save(activeId)}
                onBuild={() => void runBuild()}
              />
            </div>
            {active?.kind === "binary" ? <BinaryPreview projectId={project.id} file={active} /> : null}
            <IssuesPanel
              build={build}
              counts={counts}
              open={panelOpen}
              onToggle={() => setPanelOpen((o) => !o)}
              showLog={showLog}
              onToggleLog={() => setShowLog((s) => !s)}
              onJump={jumpToIssue}
              mainFile={mainFile}
              files={files}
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
            aria-label={historyOpen ? "Time Rewind" : "Lens PDF preview"}
            className={cx("min-w-0 flex-1 flex-col md:flex", mobileTab === "pdf" ? "flex" : "hidden")}
          >
            <div className={cx("min-h-0 flex-1 flex-col", historyOpen ? "hidden" : "flex")}>
              <Lens pdf={pdf} fileName={`${project.name.replace(/[^\w.-]+/g, "_").slice(0, 60) || "lato"}.pdf`} building={build.kind === "building"} />
            </div>
            {historyOpen ? (
              <div className="glass min-h-0 flex-1">
                <TimeRewind
                  projectId={project.id}
                  file={active}
                  getCurrentText={getCurrentText}
                  canEdit={canEdit}
                  isOwner={isOwner}
                  refreshKey={historyTick}
                  beforeRestore={saveAll}
                  onFileRestored={onFileRestored}
                  onProjectRestored={onProjectRestored}
                  onClose={() => setHistoryOpen(false)}
                />
              </div>
            ) : null}
          </section>
        </div>
      </div>
    </>
  );
}

function BinaryPreview({ projectId, file }: { projectId: string; file: FileMeta }) {
  const url = `/api/projects/${projectId}/files/${file.id}`;
  const size = file.size < 1024 * 1024 ? `${Math.max(1, Math.round(file.size / 1024))} KB` : `${(file.size / 1024 / 1024).toFixed(1)} MB`;
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-auto p-6">
      {isImagePath(file.path) ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={`${url}?v=${file.blobSha ?? file.version}`}
          alt={file.path}
          className="max-h-[65vh] max-w-full rounded-xl border border-line bg-[conic-gradient(#f3e3e2_90deg,#fdf8f7_90deg_180deg,#f3e3e2_180deg_270deg,#fdf8f7_270deg)] bg-[length:16px_16px] shadow-lg shadow-ink-soft/10"
        />
      ) : (
        <div className="flex h-32 w-28 items-center justify-center rounded-xl border border-line bg-surface font-mono text-sm font-bold uppercase text-ink-soft shadow-lg shadow-ink-soft/10">
          .{extensionOf(file.path)}
        </div>
      )}
      <div className="text-center text-sm">
        <p className="font-medium text-ink">{file.path}</p>
        <p className="text-xs text-muted">{size} · use it with {usageHint(file.path)}</p>
      </div>
      <a href={`${url}?download=1`} download className={cx(buttonStyles.ghost, "px-3 py-1.5")}>
        Download
      </a>
    </div>
  );
}

function usageHint(path: string) {
  const ext = extensionOf(path);
  if (ext === "ttf" || ext === "otf") return "\\setmainfont (XeLaTeX or LuaLaTeX)";
  return `\\includegraphics{${path}}`;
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
  files,
}: {
  build: BuildState;
  counts: { errors: number; warnings: number; info: number };
  open: boolean;
  onToggle(): void;
  showLog: boolean;
  onToggleLog(): void;
  onJump(issue: TexIssue): void;
  mainFile: string;
  files: FileMeta[];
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
                const jumpable = Boolean(issue.line && (!issue.file || files.some((f) => f.path === issue.file && f.kind === "text")));
                return (
                  <li key={i}>
                    <button
                      type="button"
                      disabled={!jumpable}
                      onClick={() => jumpable && onJump(issue)}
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
