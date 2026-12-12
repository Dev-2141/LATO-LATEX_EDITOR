"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as act from "@/app/(editor)/projects/[id]/actions";
import * as live from "@/app/(editor)/projects/[id]/collab-actions";
import * as spell from "@/app/(editor)/projects/[id]/spell-actions";
import { Speller } from "@/lib/spell/client";
import { PairWrite, makeAnchor, resolveAnchor, type Connection, type PeerState } from "@/lib/collab/client";
import type { Note, Notification, Person, Role, Suggestion } from "@/lib/data/collab";
import type { FileMeta } from "@/lib/data/project-files";
import { extensionOf, isImagePath, parentFolders } from "@/lib/files/kinds";
import { gunzipSync, strFromU8 } from "fflate";
import { bibKeys } from "@/lib/tex/bib-keys";
import { buildOutline, projectSymbols, wordCount, type OutlineEntry, type WordCount } from "@/lib/tex/project-index";
import { forwardSearch, parseSynctex, reverseSearch, type SyncIndex } from "@/lib/tex/synctex";
import type { TexIssue } from "@/lib/tex/log-parser";
import { LogoMark } from "../logo";
import { buttonStyles, cx } from "../ui";
import { Binder, type BinderFile, type BinnedItem } from "./binder";
import { Inkwell, type CompletionData, type InkwellHandle, type LineMark } from "./inkwell";
import { Lens, type LensSpot } from "./lens";
import { liveExtension, type Draft, type Mark } from "./live-extensions";
import { NotesPanel, type Composer } from "./notes-panel";
import { OutlinePanel, WordCountDialog } from "./outline-panel";
import { QuickText } from "./quick-text";
import { GitDialog } from "./git-dialog";
import { ReferenceBuilder } from "./reference-builder";
import type { SpellMenu as SpellMenuInfo } from "./spell-extension";
import { SpellMenu } from "./spell-menu";
import { ShareDialog } from "./share-dialog";
import { TimeRewind } from "./time-rewind";

type Props = {
  nonce?: string;
  project: { id: string; name: string; engine: string; mainFile: string; spellLanguage: string };
  files: FileMeta[];
  /** Text already loaded on the server: the main file and .bib files. */
  texts: Record<string, { content: string; version: number }>;
  canEdit: boolean;
  isOwner: boolean;
  role: Role;
  me: { id: string; name: string };
  /** Pair-write is configured on this server. */
  liveEnabled: boolean;
};

type SaveState = "saved" | "dirty" | "saving" | "error" | "conflict";
type BuildState =
  | { kind: "idle" }
  | { kind: "building" }
  | { kind: "done"; ok: boolean; ms: number; issues: TexIssue[]; log: string }
  | { kind: "failed"; message: string };

type Doc = { saved: string; current: string; version: number };

const SPELL_NAMES: Record<string, string> = {
  "en-US": "English (US)",
  "en-GB": "English (UK)",
  es: "Español",
  nl: "Nederlands",
  off: "Off for everyone",
};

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

const COLORS = ["bg-[#b42318]", "bg-[#1f6f8b]", "bg-[#2f6b4f]", "bg-[#8a4b0f]", "bg-[#6b3fa0]", "bg-[#a3195b]", "bg-[#3b5bdb]", "bg-[#5c6b00]"];
const RINGS = ["ring-[#b42318]", "ring-[#1f6f8b]", "ring-[#2f6b4f]", "ring-[#8a4b0f]", "ring-[#6b3fa0]", "ring-[#a3195b]", "ring-[#3b5bdb]", "ring-[#5c6b00]"];

export function Workspace({ nonce, project, files: initialFiles, texts, canEdit, isOwner, role, me, liveEnabled }: Props) {
  const router = useRouter();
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
  // Jump-link positions from the last build (unpacked on first use).
  const synctex = useRef<{ b64: string | null; index: SyncIndex | null }>({ b64: null, index: null });
  // Outline, labels and word count: every source file's text, re-read after edits.
  const indexTexts = useRef(new Map<string, string>());
  const [indexTick, setIndexTick] = useState(0);
  const indexTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleIndex = useRef(() => {
    if (indexTimer.current) clearTimeout(indexTimer.current);
    indexTimer.current = setTimeout(() => setIndexTick((n) => n + 1), 700);
  });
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
  const [gitOpen, setGitOpen] = useState(false);
  const [historyTick, setHistoryTick] = useState(0);
  const splitBox = useRef<HTMLDivElement>(null);
  const leftPane = useRef<HTMLDivElement>(null);

  // --- Pair-write, sharing, notes ------------------------------------------------
  const pw = useRef<PairWrite | null>(null);
  const liveOn = useRef(liveEnabled);
  const liveIds = useRef(new Set<string>());
  const [conn, setConn] = useState<Connection | "off">(liveEnabled ? "connecting" : "off");
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [peers, setPeers] = useState<PeerState[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [opening, setOpening] = useState(liveEnabled);
  const [shareOpen, setShareOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [notesData, setNotesData] = useState<{ fileId: string; notes: Note[]; suggestions: Suggestion[] } | null>(null);
  const [notesTick, setNotesTick] = useState(0);
  const [openedTick, setOpenedTick] = useState(0);
  const [composer, setComposer] = useState<(Composer & { fileId: string; anchor: { from: string; to: string } }) | null>(null);
  const [activeMark, setActiveMark] = useState<string | null>(null);
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [drifted, setDrifted] = useState<Set<string>>(new Set());
  const [suggestMode, setSuggestMode] = useState(role === "commenter");
  const [draftServerId, setDraftServerId] = useState<string | null>(null);
  const [inbox, setInbox] = useState<Notification[]>([]);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [liveFiles, setLiveFiles] = useState<string[]>([]);
  const suggestModeRef = useRef(suggestMode);
  useEffect(() => {
    suggestModeRef.current = suggestMode;
  }, [suggestMode]);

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
      if (liveIds.current.has(id)) return pw.current ? pw.current.flush(id) : true;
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
    const ids = [...docs.current.entries()].filter(([id, d]) => d.current !== d.saved || liveIds.current.has(id)).map(([id]) => id);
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
      scheduleIndex.current();
      if (liveIds.current.has(id)) {
        // Pair-write saves on the server; nothing to schedule here.
        doc.saved = text;
        const f = files.find((x) => x.id === id);
        if (f && extensionOf(f.path) === "bib") setBibTick((n) => n + 1);
        return;
      }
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

  /** Saves the suggestion being typed before the editor switches away from it. */
  const finishDraft = useRef<() => Promise<void>>(async () => {});

  /** Opens a text file as a live shared document. False if live editing isn't available. */
  const openLive = useCallback(async (fileId: string) => {
    const p = pw.current;
    if (!p || !liveOn.current) return false;
    try {
      const doc = await p.open(fileId);
      const text = doc.text.toString();
      docs.current.set(fileId, { saved: text, current: text, version: 0 });
      scheduleIndex.current();
      liveIds.current.add(fileId);
      setLiveFiles((xs) => (xs.includes(fileId) ? xs : [...xs, fileId]));
      // A live document always gets a fresh editor state that starts from the shared text.
      editor.current?.forget(fileId);
      editor.current?.open(fileId, text, liveExtension(doc.text, doc.provider.awareness!, doc.undo));
      return true;
    } catch (e) {
      setToast(`${e instanceof Error ? e.message : "Couldn't reach live editing."} This file opens without live co-editing for now.`);
      return false;
    }
  }, []);

  const openFile = useCallback(
    async (file: { id: string; kind: string }, line?: number) => {
      setMobileTab("source");
      await finishDraft.current();
      setComposer(null);
      if (file.kind === "text" && liveOn.current && pw.current) {
        const leaving = activeIdRef.current;
        if (leaving && leaving !== file.id) {
          const d = docs.current.get(leaving);
          if (d && d.current !== d.saved) void save(leaving);
        }
        setOpening(true);
        setActiveId(file.id);
        activeIdRef.current = file.id;
        const ok = await openLive(file.id);
        setOpening(false);
        if (ok) {
          editor.current?.setSuggestMode(suggestModeRef.current);
          setOpenedTick((n) => n + 1);
          if (line) setTimeout(() => editor.current?.jumpTo(line), 0);
          return;
        }
      }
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
        editor.current?.setSuggestMode(suggestModeRef.current);
        setOpenedTick((n) => n + 1);
        if (line) setTimeout(() => editor.current?.jumpTo(line), 0);
      }
    },
    [save, openLive],
  );

  // Show the main file once the editor exists (live when Pair-write is on).
  const refreshFilesRef = useRef<() => Promise<void>>(async () => {});
  const loadPeopleRef = useRef<() => Promise<void>>(async () => {});
  const onClosedRef = useRef<(fileId: string | null, reason: string) => void>(() => {});
  useEffect(() => {
    const first = initialFiles.find((f) => f.path === project.mainFile);
    const openClassic = () => {
      if (first) {
        editor.current?.open(first.id, docs.current.get(first.id)?.current ?? "");
        editor.current?.setSuggestMode(suggestModeRef.current);
        setOpenedTick((n) => n + 1);
      }
      setOpening(false);
    };
    if (!liveEnabled) {
      openClassic();
      return;
    }
    const p = new PairWrite(
      project.id,
      me.id,
      async (file) => {
        const r = await live.collabTicket({ projectId: project.id, file }).catch(() => ({ ok: false as const, error: "Offline." }));
        return r.ok ? r : { error: r.error };
      },
      {
        onConnection: setConn,
        onUnsynced: (id, pend) => setPending((s) => (s[id] === pend ? s : { ...s, [id]: pend })),
        onPresence: setPeers,
        onPing: (msg) => {
          if (msg.t === "notes") setNotesTick((n) => n + 1);
          else if (msg.t === "files") void refreshFilesRef.current();
          else if (msg.t === "people") void loadPeopleRef.current();
        },
        onClosed: (fileId, reason) => onClosedRef.current(fileId, reason),
      },
    );
    pw.current = p;
    const opened = liveIds.current;
    let cancelled = false;
    p.start()
      .then(async () => {
        if (cancelled || !first) return;
        const ok = await openLive(first.id);
        if (cancelled) return;
        if (ok) {
          editor.current?.setSuggestMode(suggestModeRef.current);
          setOpenedTick((n) => n + 1);
          setOpening(false);
        } else openClassic();
      })
      .catch(() => {
        if (cancelled) return;
        liveOn.current = false;
        setConn("off");
        setToast("Live co-editing is unavailable right now, so changes save the usual way.");
        openClassic();
      });
    return () => {
      cancelled = true;
      p.destroy();
      pw.current = null;
      opened.clear();
    };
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
      if (file.kind === "text" && content !== null && liveIds.current.has(file.id)) {
        // Live document: the server merges the restored text in for everyone.
        if (content !== null && version !== null) docs.current.set(file.id, { saved: content, current: content, version: 0 });
        void pw.current?.flush(file.id);
        if (!wasActive) void openFile(file);
      } else if (file.kind === "text" && content !== null) {
        // Same file on screen: replace its text in place, so Ctrl+Z can undo the restore.
        if (wasActive) editor.current?.setText(content);
        else {
          editor.current?.forget(file.id);
          editor.current?.open(file.id, content);
        }
      }
      setHistoryTick((n) => n + 1);
      setBin(null);
      pw.current?.ping({ t: "files" });
      setToast(`Restored ${file.path}. The text you replaced is still in its history.`);
    },
    [setState, openFile],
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
        if (body.pdf) {
          setPdf(b64ToBytes(body.pdf));
          synctex.current = { b64: typeof body.synctex === "string" ? body.synctex : null, index: null };
        }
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

  // Build once on open so the PDF is there straight away. With Pair-write,
  // wait until the shared text is open, so the build includes edits that
  // reached the live service but not yet the database.
  const builtOnce = useRef(false);
  useEffect(() => {
    if (opening || builtOnce.current) return;
    const t = setTimeout(() => {
      builtOnce.current = true;
      void runBuild();
    }, 0);
    return () => clearTimeout(t);
  }, [runBuild, opening]);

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
  useEffect(() => {
    refreshFilesRef.current = refreshFiles;
  }, [refreshFiles]);

  /** Tells everyone else in the project to reload the file list. */
  const filesChanged = () => pw.current?.ping({ t: "files" });

  const createFile = async (path: string) => {
    const res = await act.createFile({ projectId: project.id, path });
    if (!res.ok) return res.error;
    docs.current.set(res.file.id, { saved: "", current: "", version: res.file.version });
    const loaded = await act.loadFile(res.file.id);
    if (loaded) docs.current.set(res.file.id, { saved: loaded.content, current: loaded.content, version: loaded.version });
    setFiles((fs) => [...fs, res.file]);
    setExtraFolders((xs) => xs.filter((x) => !parentFolders(path).includes(x)));
    filesChanged();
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
    filesChanged();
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
      filesChanged();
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
    if (liveIds.current.delete(file.id)) void pw.current?.close(file.id, true);
    filesChanged();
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
    for (const f of gone) if (liveIds.current.delete(f.id)) void pw.current?.close(f.id, true);
    filesChanged();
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
    filesChanged();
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
    filesChanged();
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
      if (added.length) filesChanged();
      for (const r of added) {
        if (r.replaced && liveIds.current.has(r.file.id)) {
          // The server merges the uploaded text into the live document.
          void pw.current?.flush(r.file.id);
          continue;
        }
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
          ? `${added.length ? `${added.length} uploaded. ` : ""}Not added: ${failed.slice(0, 5).map((f) => `${f.name}: ${f.error.replace(/\.$/, "")}`).join("; ")}${failed.length > 5 ? ` and ${failed.length - 5} more` : ""}.`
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

  // --- People, presence and the server closing a document ----------------------

  const loadPeople = useCallback(async () => {
    const res = await live.loadSharing(project.id).catch(() => null);
    if (res?.ok) setPeople(res.people);
  }, [project.id]);
  useEffect(() => {
    loadPeopleRef.current = loadPeople;
    const t = setTimeout(() => void loadPeople(), 0);
    return () => clearTimeout(t);
  }, [loadPeople]);

  useEffect(() => {
    pw.current?.setWhere(activeId, role === "viewer" ? "view" : suggestMode ? "suggest" : "edit");
  }, [activeId, suggestMode, role, conn]);

  useEffect(() => {
    onClosedRef.current = (fileId, reason) => {
      if (reason === "access changed" || reason === "closed") {
        setToast("Your access to this project changed. Reloading…");
        setTimeout(() => window.location.reload(), 1500);
        return;
      }
      if (!fileId) return;
      if (reason === "too_large") {
        setToast("This file is over 2 MB, so the latest changes can't be saved. Split it into smaller files.");
        return;
      }
      liveIds.current.delete(fileId);
      editor.current?.forget(fileId);
      void pw.current?.close(fileId, true);
      if (reason === "file deleted") {
        setToast("Someone moved this file to the bin.");
        void refreshFiles();
        if (activeIdRef.current === fileId) {
          const main = files.find((f) => f.path === mainFile);
          if (main && main.id !== fileId) void openFile(main);
        }
      } else if (activeIdRef.current === fileId) {
        docs.current.delete(fileId);
        void openFile({ id: fileId, kind: "text" });
      }
    };
  });

  // --- Margin notes and Redline -------------------------------------------------

  const liveText = (fileId: string | null) => (fileId ? (pw.current?.get(fileId)?.text ?? null) : null);

  const loadNotes = useCallback(
    async (fileId: string) => {
      const res = await live.listNotes({ projectId: project.id, fileId }).catch(() => null);
      if (res && activeIdRef.current === fileId) setNotesData({ fileId, ...res });
    },
    [project.id],
  );

  useEffect(() => {
    if (!activeId || active?.kind !== "text") return;
    const t = setTimeout(() => void loadNotes(activeId), 0);
    return () => clearTimeout(t);
  }, [activeId, active?.kind, notesTick, loadNotes]);

  const loadInbox = useCallback(async () => {
    const res = await live.myNotifications(project.id).catch(() => null);
    if (res) setInbox(res);
  }, [project.id]);
  useEffect(() => {
    const t = setTimeout(() => void loadInbox(), 0);
    return () => clearTimeout(t);
  }, [loadInbox, notesTick]);

  // Highlights in the text for open notes and suggestions.
  useEffect(() => {
    const ed = editor.current;
    if (!ed || !activeId) return;
    if (!notesData || notesData.fileId !== activeId) {
      ed.setMarks([]);
      return;
    }
    const text = liveText(activeId);
    const len = ed.length();
    const out: Mark[] = [];
    const moved = new Set<string>();
    for (const n of notesData.notes) {
      if (n.threadId || !n.anchor || n.resolvedAt || n.deleted) continue;
      const r = resolveAnchor(text, n.anchor, len);
      if (r) out.push({ kind: "note", id: n.id, from: r.from, to: r.to, active: activeMark === n.id });
    }
    for (const sg of notesData.suggestions) {
      if (sg.status !== "open" || sg.id === draftServerId) continue;
      const r = resolveAnchor(text, sg.anchor, len);
      if (!r) {
        moved.add(sg.id);
        continue;
      }
      if (ed.textBetween(r.from, r.to) !== sg.original) moved.add(sg.id);
      out.push({ kind: "suggestion", id: sg.id, from: r.from, to: r.to, insert: sg.replacement, active: activeMark === sg.id });
    }
    ed.setMarks(out);
    const t = setTimeout(() => setDrifted((prev) => (prev.size === moved.size && [...moved].every((x) => prev.has(x)) ? prev : moved)), 0);
    return () => clearTimeout(t);
  }, [notesData, activeId, activeMark, draftServerId, openedTick]);

  const notesChanged = (fileId: string) => {
    void loadNotes(fileId);
    pw.current?.ping({ t: "notes", f: fileId });
  };

  const startComment = () => {
    if (role === "viewer" || !activeId || active?.kind !== "text") return;
    const sel = editor.current?.selection();
    if (!sel || sel.from === sel.to) {
      setNotesOpen(true);
      setHistoryOpen(false);
      setNoteError("Select the text you want to comment on, then press + Note.");
      return;
    }
    setNoteError(null);
    setComposer({ fileId: activeId, anchor: makeAnchor(liveText(activeId), sel.from, sel.to), quote: sel.text.slice(0, 1000), line: sel.line });
    setNotesOpen(true);
    setHistoryOpen(false);
    setMobileTab("pdf");
  };

  const noteAction = async (fn: () => Promise<{ ok: boolean; error?: string }>, fileId: string | null) => {
    setNoteBusy(true);
    setNoteError(null);
    try {
      const res = await fn();
      if (!res.ok) setNoteError(res.error ?? "Something went wrong.");
      else if (fileId) notesChanged(fileId);
      return res.ok;
    } catch {
      setNoteError("Couldn't reach the server. Try again.");
      return false;
    } finally {
      setNoteBusy(false);
    }
  };

  // Typing in suggest mode: each draft is saved (and re-saved) as a suggestion.
  const draftIds = useRef(new Map<number, string>());
  const lastDraft = useRef<{ d: Draft; fileId: string } | null>(null);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftChain = useRef<Promise<void>>(Promise.resolve());

  const saveDraft = useCallback(
    (d: Draft, fileId: string) => {
      draftChain.current = draftChain.current.then(async () => {
        const ed = editor.current;
        if (!ed || activeIdRef.current !== fileId) return;
        const original = ed.textBetween(d.from, d.to);
        const existing = draftIds.current.get(d.key) ?? null;
        if (original === d.insert) {
          if (existing) await live.decideSuggestion({ id: existing, status: "withdrawn" }).catch(() => null);
          draftIds.current.delete(d.key);
          notesChanged(fileId);
          return;
        }
        const res = await live
          .saveSuggestion({ id: existing, fileId, anchor: makeAnchor(liveText(fileId), d.from, d.to), original, replacement: d.insert, line: ed.lineAt(d.from) })
          .catch(() => ({ ok: false as const, error: "Couldn't save your suggestion. Check your connection." }));
        if (res.ok) {
          draftIds.current.set(d.key, res.id);
          if (lastDraft.current?.d.key === d.key) setDraftServerId(res.id);
          notesChanged(fileId);
        } else setToast(res.error);
      });
      return draftChain.current;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const onDraft = useCallback(
    (d: Draft | null) => {
      const prev = lastDraft.current;
      if (draftTimer.current) clearTimeout(draftTimer.current);
      if (prev && (!d || d.key !== prev.d.key)) void saveDraft(prev.d, prev.fileId);
      const fileId = activeIdRef.current;
      lastDraft.current = d && fileId ? { d, fileId } : null;
      if (!d) {
        setDraftServerId(null);
        return;
      }
      if (prev?.d.key !== d.key) setDraftServerId(draftIds.current.get(d.key) ?? null);
      draftTimer.current = setTimeout(() => fileId && void saveDraft(d, fileId), 700);
    },
    [saveDraft],
  );

  useEffect(() => {
    finishDraft.current = async () => {
      if (draftTimer.current) clearTimeout(draftTimer.current);
      const prev = lastDraft.current;
      if (prev) await saveDraft(prev.d, prev.fileId);
      lastDraft.current = null;
      setDraftServerId(null);
    };
  });

  const toggleSuggest = () => {
    const next = !suggestMode;
    if (!next) {
      void finishDraft.current();
      editor.current?.clearDraft();
    }
    setSuggestMode(next);
    editor.current?.setSuggestMode(next);
  };

  const decide = async (sg: Suggestion, status: "accepted" | "rejected" | "withdrawn", force = false) => {
    const fileId = activeIdRef.current;
    if (!fileId) return;
    if (status === "accepted") {
      const ed = editor.current;
      const r = ed ? resolveAnchor(liveText(fileId), sg.anchor, ed.length()) : null;
      if (!ed || !r) {
        setNoteError("The text this suggestion changes is gone. Reject it instead.");
        return;
      }
      if (ed.textBetween(r.from, r.to) !== sg.original && !force) {
        setDrifted((d) => new Set([...d, sg.id]));
        return;
      }
      ed.replaceRange(r.from, r.to, sg.replacement);
    }
    await noteAction(() => live.decideSuggestion({ id: sg.id, status }), fileId);
  };

  const focusMark = (id: string) => {
    setActiveMark(id);
    if (!notesData) return;
    const text = liveText(notesData.fileId);
    const n = notesData.notes.find((x) => x.id === id);
    const sg = notesData.suggestions.find((x) => x.id === id);
    const a = n?.anchor ?? sg?.anchor;
    const r = a && editor.current ? resolveAnchor(text, a, editor.current.length()) : null;
    if (r) editor.current?.scrollTo(r.from);
    else if (n?.line ?? sg?.line) editor.current?.jumpTo((n?.line ?? sg?.line)!);
  };

  const openFromInbox = async (n: Notification) => {
    setInboxOpen(false);
    void live.markNotificationsRead([n.id]).then(() => loadInbox());
    const f = n.fileId ? files.find((x) => x.id === n.fileId) : null;
    if (f) await openFile(f);
    setNotesOpen(true);
    setHistoryOpen(false);
    setMobileTab("pdf");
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

  // --- Spelling ----------------------------------------------------------------

  const [spellLang, setSpellLang] = useState(project.spellLanguage);
  const [spellMine, setSpellMine] = useState(true);
  const [spellMenu, setSpellMenu] = useState<SpellMenuInfo | null>(null);
  const speller = useRef<Speller | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        if (localStorage.getItem("lato-spell-off") === "1") setSpellMine(false);
      } catch {
        /* storage blocked */
      }
    }, 0);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    if (spellLang === "off" || !spellMine) {
      speller.current = null;
      editor.current?.respell();
      return;
    }
    let alive = true;
    let mine: Speller | null = null;
    void spell.myWords().then((words) => {
      if (!alive) return;
      mine = new Speller(spellLang, words);
      speller.current = mine;
      editor.current?.respell();
    });
    return () => {
      alive = false;
      mine?.destroy();
      if (speller.current === mine) speller.current = null;
    };
  }, [spellLang, spellMine]);

  // Visual mode (beta), remembered on this device.
  const [visual, setVisual] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        if (localStorage.getItem("lato-visual") === "1") setVisual(true);
      } catch {
        /* storage blocked */
      }
    }, 0);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    editor.current?.setVisual(visual);
  }, [visual, openedTick]);
  const toggleVisual = () => {
    const next = !visual;
    setVisual(next);
    try {
      localStorage.setItem("lato-visual", next ? "1" : "0");
    } catch {
      /* storage blocked */
    }
  };

  const getSpeller = useCallback(() => speller.current, []);
  const suggestWords = useCallback(async (word: string) => (speller.current ? speller.current.suggest(word) : []), []);
  const closeSpellMenu = useCallback(() => setSpellMenu(null), []);

  const chooseSpelling = async (value: string) => {
    if (value === "me-off") {
      setSpellMine(false);
      try {
        localStorage.setItem("lato-spell-off", "1");
      } catch {
        /* storage blocked */
      }
      return;
    }
    setSpellMine(true);
    try {
      localStorage.removeItem("lato-spell-off");
    } catch {
      /* storage blocked */
    }
    if (!isOwner || value === spellLang) return;
    const before = spellLang;
    setSpellLang(value);
    const res = await spell.setSpellLanguage({ projectId: project.id, lang: value });
    if (!res.ok) {
      setSpellLang(before);
      setToast("Only the project owner can change the spelling language.");
    }
  };

  const addToDictionary = async (word: string) => {
    setSpellMenu(null);
    speller.current?.add(word);
    editor.current?.respell();
    const res = await spell.addWord(word);
    if (!res.ok) setToast(res.error ?? "Couldn't add the word to your dictionary.");
  };

  // --- Outline, labels, word count ------------------------------------------

  const loadIndexTexts = useCallback(async () => {
    const rows = await act.projectTexts(project.id);
    if (!rows) return;
    indexTexts.current = new Map(rows.map((r) => [r.id, r.content]));
    setIndexTick((n) => n + 1);
  }, [project.id]);
  useEffect(() => {
    const t = setTimeout(() => void loadIndexTexts(), 0);
    return () => clearTimeout(t);
  }, [loadIndexTexts, files.length]);

  const sourceTexts = useCallback(() => {
    const out = new Map<string, string>();
    for (const f of files) {
      if (f.kind !== "text") continue;
      const t = docs.current.get(f.id)?.current ?? indexTexts.current.get(f.id);
      if (t !== undefined) out.set(f.path, t);
    }
    return out;
  }, [files]);

  const [symbols, setSymbols] = useState<ReturnType<typeof projectSymbols>>({ labels: [], commands: [], environments: [] });
  const [outline, setOutline] = useState<OutlineEntry[]>([]);
  const [outlineOpen, setOutlineOpen] = useState(true);
  const [cursorLine, setCursorLine] = useState(1);
  const [words, setWords] = useState<WordCount | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      const texts = sourceTexts();
      setSymbols(projectSymbols(texts));
      setOutline(buildOutline(mainFile, texts));
    }, 0);
    return () => clearTimeout(t);
  }, [indexTick, sourceTexts, mainFile]);

  const currentHeading = useMemo(() => {
    if (!active) return -1;
    let at = -1;
    outline.forEach((e, i) => {
      if (e.file === active.path && e.line <= cursorLine) at = i;
    });
    return at;
  }, [outline, active, cursorLine]);

  const cursorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCursor = useCallback((line: number) => {
    if (cursorTimer.current) clearTimeout(cursorTimer.current);
    cursorTimer.current = setTimeout(() => setCursorLine(line), 200);
  }, []);

  const jumpToSource = (path: string, line: number) => {
    const target = files.find((f) => f.path === path);
    if (!target || target.kind !== "text") return;
    if (target.id === activeId) {
      setMobileTab("source");
      editor.current?.jumpTo(line);
    } else void openFile(target, line);
  };

  const showWordCount = async () => {
    await loadIndexTexts();
    setWords(wordCount(mainFile, sourceTexts()));
  };

  // --- Git pull: bring every open copy up to date ---------------------------------

  const afterPull = async () => {
    const res = await act.listProjectFiles(project.id);
    if (!res) return;
    setFiles(res.files);
    setMainFile(res.mainFile);
    for (const f of res.files) {
      if (f.kind !== "text") continue;
      if (liveIds.current.has(f.id)) {
        // The live service merges the pulled text in for everyone.
        void pw.current?.flush(f.id);
        continue;
      }
      const d = docs.current.get(f.id);
      if (!d) continue;
      const loaded = await act.loadFile(f.id);
      if (!loaded || loaded.content === d.saved) continue;
      docs.current.set(f.id, { saved: loaded.content, current: loaded.content, version: loaded.version });
      setState(f.id, "saved");
      if (activeIdRef.current === f.id) editor.current?.setText(loaded.content);
      else editor.current?.forget(f.id);
    }
    const active = activeIdRef.current;
    if (active && !res.files.some((f) => f.id === active)) {
      const main = res.files.find((f) => f.path === res.mainFile) ?? res.files.find((f) => f.kind === "text");
      if (main) void openFile(main);
    }
    setBibTick((n) => n + 1);
    void loadIndexTexts();
    pw.current?.ping({ t: "files" });
  };

  // --- Quick text and the reference builder -----------------------------------

  const [quickOpen, setQuickOpen] = useState(false);
  const [quickText, setQuickText] = useState("");
  const [refOpen, setRefOpen] = useState<{ taken: string[] } | null>(null);
  const canInsertText = (canEdit || role === "commenter") && active?.kind === "text";
  const canCiteHere = canEdit && active?.kind === "text" && extensionOf(active.path) === "tex";

  /** Puts text at the cursor as if typed, so Redline and Pair-write treat it like typing. */
  const insertAtCursor = (text: string, block: boolean) => {
    const sel = editor.current?.selection();
    if (!sel) return;
    let insert = text;
    if (block) {
      const before = sel.from > 0 ? editor.current!.textBetween(Math.max(0, sel.from - 2), sel.from) : "\n\n";
      const after = editor.current!.textBetween(sel.to, sel.to + 1);
      if (!before.endsWith("\n")) insert = `\n\n${insert}`;
      else if (before !== "\n\n" && sel.from > 1) insert = `\n${insert}`;
      if (after && after !== "\n") insert = `${insert}\n\n`;
      else if (after === "\n") insert = `${insert}\n`;
    }
    editor.current?.typeOver(sel.from, sel.to, insert);
  };

  const openReferences = async () => {
    await loadIndexTexts();
    const taken = new Set(citeKeys.map((k) => k.key));
    for (const [path, text] of sourceTexts()) if (extensionOf(path) === "bib") for (const k of bibKeys(text)) taken.add(k.key);
    setRefOpen({ taken: [...taken] });
  };

  /** Appends BibTeX to a .bib file and brings every open copy of it up to date. */
  const appendBib = async (path: string, entry: string) => {
    if (!(await saveAll())) return { error: "Some changes haven't saved yet. Try again in a moment." } as const;
    const res = await act.appendToBib({ projectId: project.id, path, entry });
    if (!res.ok) return { error: res.error } as const;
    const { file, content, version, created } = res;
    setFiles((fs) => (fs.some((f) => f.id === file.id) ? fs.map((f) => (f.id === file.id ? file : f)) : [...fs, file]));
    indexTexts.current.set(file.id, content);
    if (liveIds.current.has(file.id)) {
      // Live document: the live service merges the new entries in for everyone.
      docs.current.set(file.id, { saved: content, current: content, version: 0 });
      void pw.current?.flush(file.id);
    } else {
      docs.current.set(file.id, { saved: content, current: content, version });
      setState(file.id, "saved");
      if (activeIdRef.current === file.id) editor.current?.setText(content);
      else editor.current?.forget(file.id);
    }
    setBibTick((n) => n + 1);
    pw.current?.ping({ t: "files" });
    return { file, created } as const;
  };

  const importReferences = async ({ entries, path, count }: { entries: string; path: string; count: number }) => {
    const res = await appendBib(path, entries);
    if ("error" in res) return res.error ?? "Couldn't import.";
    setRefOpen(null);
    setToast(`Imported ${count} reference${count === 1 ? "" : "s"} into ${path}.`);
    return null;
  };

  const addReference = async ({ entry, key, path, cite }: { entry: string; key: string; path: string; cite: boolean }) => {
    const res = await appendBib(path, entry);
    if ("error" in res) return res.error ?? "Couldn't add the reference.";
    const { file, created } = res;
    if (cite && activeIdRef.current !== file.id) {
      // "as shown in~\cite{x}": a tie keeps the number on the same line as the word before it.
      const sel = editor.current?.selection();
      const before = sel && sel.from > 0 ? editor.current!.textBetween(sel.from - 1, sel.from) : "";
      const after = sel ? editor.current!.textBetween(sel.to, sel.to + 1) : "";
      const tie = /[\p{L}\p{N}.,;:)\]]/u.test(before) ? "~" : "";
      const gap = /[\p{L}\p{N}]/u.test(after) ? " " : "";
      insertAtCursor(`${tie}\\cite{${key}}${gap}`, false);
    }
    setRefOpen(null);
    setToast(created ? `Added ${key} to a new ${path}. Add \\bibliography{${path.replace(/\.bib$/, "")}} to your document if it isn't there yet.` : `Added ${key} to ${path}.`);
    return null;
  };

  const [needsUrlPackage, setNeedsUrlPackage] = useState(false);
  const openQuickText = () => {
    const main = files.find((f) => f.path === mainFile);
    const text = main ? (docs.current.get(main.id)?.current ?? indexTexts.current.get(main.id) ?? "") : "";
    setNeedsUrlPackage(!/\\usepackage(\[[^\]]*\])?\{[^}]*\b(url|hyperref|xurl)\b/.test(text));
    setQuickOpen(true);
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
      labels: symbols.labels.map((l) => ({ name: l.name, detail: `${l.file}:${l.line}${l.context ? ` · ${l.context}` : ""}` })),
      userCommands: symbols.commands,
      userEnvironments: symbols.environments,
    }),
    [files, mainFile, citeKeys, symbols],
  );

  // --- Jump-link: source <-> PDF -------------------------------------------

  const [lensSpot, setLensSpot] = useState<LensSpot | null>(null);
  const syncIndex = useCallback((): SyncIndex | null => {
    const { b64, index } = synctex.current;
    if (index) return index;
    if (!b64) return null;
    let parsed: SyncIndex | null = null;
    try {
      const paths = files.filter((f) => f.kind === "text").map((f) => f.path);
      parsed = parseSynctex(strFromU8(gunzipSync(b64ToBytes(b64))), paths);
    } catch {
      parsed = null;
    }
    synctex.current = { b64: null, index: parsed };
    return parsed;
  }, [files]);

  const locateInPdf = () => {
    if (!active || active.kind !== "text") return;
    const sel = editor.current?.selection();
    const index = syncIndex();
    if (!sel || !index) {
      setToast("Build the PDF first, then try again.");
      return;
    }
    const spot = forwardSearch(index, active.path, sel.line);
    if (!spot) {
      setToast(`Line ${sel.line} of ${active.path} isn't in the last PDF. Build again if you've just added it.`);
      return;
    }
    setLensSpot({ ...spot, key: Date.now() });
    setMobileTab("pdf");
  };

  const pickInPdf = (page: number, x: number, y: number) => {
    const index = syncIndex();
    const hit = index ? reverseSearch(index, page, x, y) : null;
    if (!hit) return;
    const target = files.find((f) => f.path === hit.file);
    if (!target || target.kind !== "text") return;
    if (target.id === activeId) {
      setMobileTab("source");
      editor.current?.jumpTo(hit.line);
    } else void openFile(target, hit.line);
  };

  const jumpToIssue = (issue: TexIssue) => {
    if (!issue.line) return;
    const target = issue.file ? files.find((f) => f.path === issue.file) : files.find((f) => f.path === mainFile);
    if (!target || target.kind !== "text") return;
    if (target.id === activeId) editor.current?.jumpTo(issue.line);
    else void openFile(target, issue.line);
  };

  const activeIsLive = Boolean(activeId && liveFiles.includes(activeId) && conn !== "off");
  const activeState: SaveState = activeIsLive ? (activeId && pending[activeId] ? "saving" : "saved") : (activeId && states[activeId]) || "saved";
  const liveLabel =
    conn === "connected" ? (activeState === "saving" ? "Syncing…" : "Live · all changes saved") : conn === "connecting" ? "Reconnecting… your typing is kept" : "Offline · changes kept on this device";
  const dirty = useMemo(
    () => new Set(Object.entries(states).filter(([, st]) => st !== "saved").map(([id]) => id)),
    [states],
  );
  const otherUnsaved = [...dirty].filter((id) => id !== activeId).length;
  const openNoteCount =
    notesData && notesData.fileId === activeId
      ? notesData.notes.filter((n) => !n.threadId && !n.resolvedAt && !n.deleted).length + notesData.suggestions.filter((x) => x.status === "open").length
      : 0;
  const unread = inbox.filter((n) => !n.readAt).length;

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
      <header className="relative z-20 flex h-14 shrink-0 items-center gap-3 border-b border-white/50 bg-paper/60 px-3 backdrop-blur-xl sm:px-4">
        <Link href="/projects" className="flex items-center gap-2 rounded-lg p-1 hover:bg-line/50" aria-label="Back to projects">
          <LogoMark className="h-9 w-auto" />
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
              {activeIsLive && canEdit ? liveLabel : canEdit ? saveLabel[activeState] : role === "commenter" ? "Suggesting and notes only" : "Read only"}
              {otherUnsaved ? ` (+${otherUnsaved} other file${otherUnsaved === 1 ? "" : "s"} saving)` : ""} ·{" "}
              {active?.path ?? "no file open"}
            </span>
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Presence peers={peers} meId={me.id} files={files} onOpen={(id) => {
            const f = files.find((x) => x.id === id);
            if (f) void openFile(f);
          }} />
          {role === "editor" || role === "owner" ? (
            <button
              type="button"
              onClick={toggleSuggest}
              aria-pressed={suggestMode}
              title="Suggest mode: your typing becomes suggestions others can accept or reject"
              className={cx(buttonStyles.ghost, "hidden px-3 py-2 sm:inline-flex", suggestMode && "border-[#2f8c50]/50 bg-[#e6f4ea] text-[#1f6b3a]")}
            >
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                <path d="M4 15.5 13.8 5.7a1.6 1.6 0 0 1 2.3 2.3L6.3 17.8 3 18.5l1-3Z" strokeLinejoin="round" />
              </svg>
              <span className="hidden lg:inline">{suggestMode ? "Suggesting" : "Suggest"}</span>
            </button>
          ) : role === "commenter" ? (
            <span className="hidden rounded-full bg-[#e6f4ea] px-2.5 py-1 text-xs font-semibold text-[#1f6b3a] sm:inline">Suggesting</span>
          ) : null}
          <button
            type="button"
            onClick={() => {
              setNotesOpen((o) => !o);
              setHistoryOpen(false);
              setMobileTab("pdf");
            }}
            aria-pressed={notesOpen}
            title="Margin notes and suggestions"
            className={cx(buttonStyles.ghost, "relative px-3 py-2", notesOpen && "border-accent/40 bg-accent-wash/70 text-accent")}
          >
            <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
              <path d="M4 4.5h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H9l-4 3v-3H4a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1Z" strokeLinejoin="round" />
            </svg>
            <span className="hidden sm:inline">Notes</span>
            {openNoteCount ? (
              <span className="rounded-full bg-[#d69614] px-1.5 text-[10px] font-bold leading-4 text-white">{openNoteCount}</span>
            ) : null}
          </button>
          <div className="relative">
            <button
              type="button"
              onClick={() => setInboxOpen((o) => !o)}
              aria-expanded={inboxOpen}
              aria-label={`Mentions and replies${unread ? ` (${unread} new)` : ""}`}
              title="Mentions and replies"
              className="relative rounded-lg p-2 text-ink-soft hover:bg-line/50"
            >
              <svg viewBox="0 0 20 20" className="h-4.5 w-4.5" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                <path d="M10 3a4.5 4.5 0 0 0-4.5 4.5v2.8L4 13h12l-1.5-2.7V7.5A4.5 4.5 0 0 0 10 3ZM8.3 15.5a1.8 1.8 0 0 0 3.4 0" strokeLinejoin="round" />
              </svg>
              {unread ? <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-accent" aria-hidden="true" /> : null}
            </button>
            {inboxOpen ? (
              <div className="absolute right-0 top-full z-30 mt-2 w-80 overflow-hidden rounded-2xl border border-line bg-paper shadow-xl shadow-ink/15">
                <p className="border-b border-line/70 px-4 py-2 text-xs font-semibold uppercase tracking-[0.12em] text-muted">Mentions and replies</p>
                {inbox.length === 0 ? (
                  <p className="px-4 py-4 text-sm text-muted">Nothing yet. When someone @mentions you, it shows up here.</p>
                ) : (
                  <ul className="max-h-80 overflow-y-auto">
                    {inbox.map((n) => (
                      <li key={n.id}>
                        <button type="button" onClick={() => void openFromInbox(n)} className={cx("block w-full px-4 py-2.5 text-left text-sm hover:bg-line/40", !n.readAt && "bg-accent-wash/40")}>
                          <span className="block text-xs text-muted">
                            <strong className="text-ink">{n.actorName}</strong> {n.kind === "reply" ? "replied" : "mentioned you"}
                          </span>
                          <span className="line-clamp-2 block text-ink">{n.excerpt}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => setShareOpen(true)}
            title="People and sharing"
            className={cx(buttonStyles.ghost, "px-3 py-2")}
          >
            <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
              <circle cx="7.5" cy="7" r="2.8" />
              <path d="M2.5 16.5c.6-2.8 2.6-4.3 5-4.3s4.4 1.5 5 4.3M13 4.6a2.6 2.6 0 0 1 0 4.9M14.8 12.5c1.4.5 2.4 1.8 2.7 4" strokeLinecap="round" />
            </svg>
            <span className="hidden sm:inline">Share</span>
          </button>
          <label className="hidden items-center gap-2 text-xs text-muted xl:flex">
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
          <label className="hidden items-center gap-2 text-xs text-muted xl:flex">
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
              setNotesOpen(false);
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
          {role !== "viewer" && role !== "commenter" ? (
            <button
              type="button"
              onClick={() => setGitOpen(true)}
              title="Bridges: push to and pull from a Git repository"
              className={cx(buttonStyles.ghost, "px-3 py-2")}
            >
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                <circle cx="6" cy="5" r="1.8" />
                <circle cx="6" cy="15" r="1.8" />
                <circle cx="14" cy="8" r="1.8" />
                <path d="M6 6.8v6.4M14 9.8c0 3-3.5 2.6-7 4" strokeLinecap="round" />
              </svg>
              <span className="hidden sm:inline">Git</span>
            </button>
          ) : null}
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
          <OutlinePanel
            entries={outline}
            current={currentHeading}
            open={outlineOpen}
            onToggle={() => setOutlineOpen((o) => !o)}
            onJump={(e) => jumpToSource(e.file, e.line)}
            onWordCount={() => void showWordCount()}
          />
        </aside>

        <div ref={splitBox} className={cx("min-h-0 min-w-0 flex-1", mobileTab === "files" ? "hidden md:flex" : "flex")}>
          <section
            ref={leftPane}
            aria-label="Inkwell editor"
            className={cx(
              "glass relative min-w-0 flex-col border-r border-line/70 md:flex md:shrink-0 md:grow-0",
              mobileTab === "source" ? "flex w-full" : "hidden",
            )}
          >
            <div className={cx("flex h-9 shrink-0 items-center gap-2 border-b border-line/70 px-3 text-xs text-muted", active?.kind === "binary" && "hidden")}>
              <span className="truncate font-mono">{active?.path}</span>
              <div className="ml-auto flex items-center gap-3">
                <button
                  type="button"
                  onClick={openQuickText}
                  title="Write plain text in a separate box and insert it as LaTeX"
                  className="rounded-md border border-line-strong bg-surface/80 px-2 py-0.5 text-xs text-ink hover:bg-surface"
                >
                  Quick text
                </button>
                {canEdit ? (
                  <button
                    type="button"
                    onClick={() => void openReferences()}
                    title="Build an IEEE-style reference and add it to a .bib file"
                    className="rounded-md border border-line-strong bg-surface/80 px-2 py-0.5 text-xs text-ink hover:bg-surface"
                  >
                    Add reference
                  </button>
                ) : null}
                <button
                  type="button"
                  aria-pressed={visual}
                  onClick={toggleVisual}
                  title="Visual mode shows headings, bold text and lists as they'll look, and hides the preamble. The text stays LaTeX."
                  className={cx(
                    "flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs",
                    visual ? "border-ink-soft bg-ink-soft text-paper" : "border-line-strong bg-surface/80 text-ink hover:bg-surface",
                  )}
                >
                  Visual <span className={cx("rounded px-1 text-[10px] font-semibold uppercase", visual ? "bg-paper/20" : "bg-line/70")}>beta</span>
                </button>
                <label className="flex items-center gap-1.5">
                  <span>Spelling</span>
                  <select
                    aria-label="Spelling"
                    value={spellMine ? spellLang : "me-off"}
                    onChange={(e) => void chooseSpelling(e.target.value)}
                    className="rounded-md border border-line-strong bg-surface/80 px-1.5 py-0.5 text-xs text-ink"
                  >
                    {(isOwner ? Object.keys(SPELL_NAMES) : [spellLang]).map((k) => (
                      <option key={k} value={k}>
                        {SPELL_NAMES[k]}
                      </option>
                    ))}
                    <option value="me-off">Off for me</option>
                  </select>
                </label>
              </div>
            </div>
            <div className={cx("min-h-0 flex-1", active?.kind === "binary" && "hidden")}>
              <Inkwell
                ref={editor}
                nonce={nonce}
                readOnly={role === "viewer"}
                marks={marks}
                completions={completions}
                onChange={onChange}
                onSave={() => activeId && void save(activeId)}
                onBuild={() => void runBuild()}
                onDraft={onDraft}
                onMarkClick={(id) => {
                  setActiveMark(id);
                  setNotesOpen(true);
                  setHistoryOpen(false);
                }}
                onComment={startComment}
                onLocate={locateInPdf}
                onCursor={onCursor}
                getSpeller={getSpeller}
                onSpellMenu={setSpellMenu}
              />
            </div>
            {opening && active?.kind !== "binary" ? (
              <p className="pointer-events-none absolute left-1/2 top-6 -translate-x-1/2 rounded-full bg-ink-soft/90 px-3 py-1 text-xs font-medium text-paper shadow" role="status">
                Opening live document…
              </p>
            ) : null}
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
            aria-label={historyOpen ? "Time Rewind" : notesOpen ? "Margin notes" : "Lens PDF preview"}
            className={cx("min-w-0 flex-1 flex-col md:flex", mobileTab === "pdf" ? "flex" : "hidden")}
          >
            <div className={cx("min-h-0 flex-1 flex-col", historyOpen || notesOpen ? "hidden" : "flex")}>
              <Lens pdf={pdf} fileName={`${project.name.replace(/[^\w.-]+/g, "_").slice(0, 60) || "lato"}.pdf`} building={build.kind === "building"}
                spot={lensSpot}
                onPick={pickInPdf}
                onLocate={locateInPdf}
                canLocate={Boolean(active && active.kind === "text")}
              />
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
            {notesOpen && !historyOpen ? (
              <div className="glass min-h-0 flex-1">
                <NotesPanel
                  fileLabel={active?.path ?? null}
                  notes={notesData?.fileId === activeId ? notesData.notes : []}
                  suggestions={notesData?.fileId === activeId ? notesData.suggestions : []}
                  people={people}
                  me={{ id: me.id, role }}
                  composer={composer && composer.fileId === activeId ? composer : null}
                  activeId={activeMark}
                  drifted={drifted}
                  draftId={draftServerId}
                  busy={noteBusy}
                  error={noteError}
                  onFocus={focusMark}
                  onStartComment={startComment}
                  onCancelComposer={() => setComposer(null)}
                  onAdd={async (body, mentions) => {
                    const c = composer;
                    if (!c) return false;
                    const ok = await noteAction(
                      () => live.addNote({ fileId: c.fileId, body, anchor: c.anchor, quote: c.quote, line: c.line, mentions }),
                      c.fileId,
                    );
                    if (ok) setComposer(null);
                    return ok;
                  }}
                  onReply={(threadId, body, mentions) =>
                    noteAction(() => live.addNote({ fileId: activeId!, body, threadId, mentions }), activeId)
                  }
                  onEdit={(id, body) => noteAction(() => live.editNote({ id, body }), activeId)}
                  onDelete={(id) => void noteAction(() => live.deleteNote(id), activeId)}
                  onResolve={(id, resolved) => void noteAction(() => live.resolveNote({ id, resolved }), activeId)}
                  onDecide={(sg, status, force) => void decide(sg, status, force)}
                  onClose={() => {
                    setNotesOpen(false);
                    setComposer(null);
                  }}
                />
              </div>
            ) : null}
          </section>
        </div>
      </div>
      {spellMenu ? (
        <SpellMenu
          menu={spellMenu}
          suggest={suggestWords}
          canEdit={canEdit || role === "commenter"}
          onReplace={(text) => {
            setSpellMenu(null);
            editor.current?.typeOver(spellMenu.from, spellMenu.to, text);
          }}
          onAdd={() => void addToDictionary(spellMenu.word)}
          onIgnore={() => {
            setSpellMenu(null);
            speller.current?.add(spellMenu.word);
            editor.current?.respell();
          }}
          onClose={closeSpellMenu}
        />
      ) : null}
      {gitOpen ? (
        <GitDialog projectId={project.id} beforeSync={saveAll} onPulled={() => void afterPull()} onClose={() => setGitOpen(false)} />
      ) : null}
      {quickOpen ? (
        <QuickText
          text={quickText}
          onText={setQuickText}
          canInsert={canInsertText}
          needsUrlPackage={needsUrlPackage}
          onInsert={(latex) => {
            setQuickOpen(false);
            insertAtCursor(latex, true);
            setQuickText("");
          }}
          onClose={() => setQuickOpen(false)}
        />
      ) : null}
      {refOpen ? (
        <ReferenceBuilder
          bibFiles={files.filter((f) => extensionOf(f.path) === "bib").map((f) => f.path)}
          takenKeys={refOpen.taken}
          canCite={canCiteHere}
          onAdd={addReference}
          onImport={importReferences}
          onClose={() => setRefOpen(null)}
        />
      ) : null}
      {words ? (
        <WordCountDialog
          count={words}
          onClose={() => setWords(null)}
          onJump={(file, line) => {
            setWords(null);
            jumpToSource(file, line);
          }}
        />
      ) : null}
      {shareOpen ? (
        <ShareDialog
          projectId={project.id}
          projectName={project.name}
          onClose={() => setShareOpen(false)}
          onChanged={() => {
            void loadPeople();
            pw.current?.ping({ t: "people" });
          }}
          onLeft={() => router.push("/projects")}
        />
      ) : null}
    </>
  );
}

function Presence({ peers, meId, files, onOpen }: { peers: PeerState[]; meId: string; files: FileMeta[]; onOpen(fileId: string): void }) {
  // One avatar per person (they may have several tabs open).
  const byUser = new Map<string, PeerState>();
  for (const p of peers) if (p.userId !== meId && !byUser.has(p.userId)) byUser.set(p.userId, p);
  const list = [...byUser.values()];
  if (list.length === 0) return null;
  return (
    <div className="mr-1 hidden items-center -space-x-1.5 md:flex" aria-label={`${list.length} other${list.length === 1 ? "" : "s"} here now`}>
      {list.slice(0, 5).map((p) => {
        const file = files.find((f) => f.id === p.fileId);
        return (
          <button
            key={p.userId}
            type="button"
            onClick={() => p.fileId && onOpen(p.fileId)}
            title={`${p.name}${file ? ` · ${p.mode === "suggest" ? "suggesting in" : p.mode === "view" ? "reading" : "in"} ${file.path}` : ""}`}
            className={cx("flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold text-white ring-2 ring-offset-1 ring-offset-paper", COLORS[p.color], RINGS[p.color])}
          >
            {p.name.charAt(0).toUpperCase()}
          </button>
        );
      })}
      {list.length > 5 ? <span className="pl-2 text-xs text-muted">+{list.length - 5}</span> : null}
    </div>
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
