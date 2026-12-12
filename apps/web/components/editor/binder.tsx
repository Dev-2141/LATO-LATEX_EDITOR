"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { BINARY_TYPES, TEXT_EXTENSIONS, extensionOf, parentFolders, pathProblem } from "@/lib/files/kinds";
import { cx } from "../ui";

export type BinderFile = { id: string; path: string; kind: "text" | "binary"; size: number };
export type BinnedItem = { id: string; path: string; deletedAt: string };

type Op = Promise<string | null>; // an error message, or null when it worked

type Props = {
  files: BinderFile[];
  extraFolders: string[];
  activeId: string | null;
  mainFile: string;
  dirty: Set<string>;
  canEdit: boolean;
  isOwner: boolean;
  uploading: boolean;
  bin: BinnedItem[] | null;
  onOpen(file: BinderFile): void;
  downloadUrl(file: BinderFile): string;
  onCreateFile(path: string): Op;
  onCreateFolder(path: string): Op;
  onRenameFile(file: BinderFile, path: string): Op;
  onRenameFolder(from: string, to: string): Op;
  onDeleteFile(file: BinderFile): Op;
  onDeleteFolder(folder: string): Op;
  onSetMain(path: string): Op;
  onUpload(files: File[], folder: string): void;
  onShowBin(): void;
  onRestore(item: BinnedItem): Op;
};

type Node = { type: "folder"; path: string; name: string; children: Node[] } | { type: "file"; file: BinderFile; name: string };

type Editing =
  | { mode: "new-file" | "new-folder"; folder: string }
  | { mode: "rename-file"; file: BinderFile }
  | { mode: "rename-folder"; folder: string };

const ACCEPT = [
  ...[...TEXT_EXTENSIONS].map((e) => `.${e}`),
  ...Object.keys(BINARY_TYPES).map((e) => `.${e}`),
  ".zip",
].join(",");

const DRAG_TYPE = "application/x-lato-path";

// Indentation by depth. Classes, not inline styles, so the strict CSP holds.
const FOLDER_PAD = ["pl-2", "pl-[22px]", "pl-[36px]", "pl-[50px]", "pl-[64px]", "pl-[78px]", "pl-[92px]", "pl-[106px]"];
const FILE_PAD = ["pl-5", "pl-[34px]", "pl-[48px]", "pl-[62px]", "pl-[76px]", "pl-[90px]", "pl-[104px]", "pl-[118px]"];
const pad = (list: string[], depth: number) => list[Math.min(depth, list.length - 1)];

function buildTree(files: BinderFile[], extraFolders: string[]): Node[] {
  const root: Node = { type: "folder", path: "", name: "", children: [] };
  const folders = new Map<string, Node & { type: "folder" }>([["", root as Node & { type: "folder" }]]);
  const ensure = (path: string): Node & { type: "folder" } => {
    const hit = folders.get(path);
    if (hit) return hit;
    const parent = ensure(path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
    const node = { type: "folder" as const, path, name: path.slice(path.lastIndexOf("/") + 1), children: [] };
    parent.children.push(node);
    folders.set(path, node);
    return node;
  };
  for (const f of extraFolders) ensure(f);
  for (const file of files) {
    const dir = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "";
    ensure(dir).children.push({ type: "file", file, name: file.path.slice(file.path.lastIndexOf("/") + 1) });
  }
  const sort = (nodes: Node[]) => {
    nodes.sort((a, b) =>
      a.type !== b.type ? (a.type === "folder" ? -1 : 1) : a.name.localeCompare(b.name, undefined, { numeric: true }),
    );
    for (const n of nodes) if (n.type === "folder") sort(n.children);
  };
  sort(root.children);
  return (root as Node & { type: "folder" }).children;
}

function formatSize(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function Binder(props: Props) {
  const { files, extraFolders, activeId, mainFile, dirty, canEdit, isOwner } = props;
  const tree = useMemo(() => buildTree(files, extraFolders), [files, extraFolders]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Editing | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [binOpen, setBinOpen] = useState(false);
  const uploadInput = useRef<HTMLInputElement>(null);
  const uploadFolder = useRef("");

  // Show the folder that holds the open file.
  useEffect(() => {
    const active = files.find((f) => f.id === activeId);
    if (!active) return;
    const parents = parentFolders(active.path);
    const t = setTimeout(() => {
      setCollapsed((c) => {
        if (!parents.some((p) => c.has(p))) return c;
        const next = new Set(c);
        for (const p of parents) next.delete(p);
        return next;
      });
    }, 0);
    return () => clearTimeout(t);
  }, [activeId, files]);

  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== "Escape") return;
      if (e instanceof MouseEvent && (e.target as HTMLElement).closest("[data-binder-menu]")) return;
      setMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
    };
  }, [menu]);

  const run = async (op: Op) => {
    const err = await op;
    setNotice(err);
    return err;
  };

  const startUpload = (folder: string) => {
    uploadFolder.current = folder;
    uploadInput.current?.click();
  };

  const toggle = (path: string) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  // --- Drag and drop: move inside the tree, or upload from the computer -----

  const onDragOver = (e: React.DragEvent, folder: string) => {
    if (!canEdit) return;
    const internal = e.dataTransfer.types.includes(DRAG_TYPE);
    const external = e.dataTransfer.types.includes("Files");
    if (!internal && !external) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = internal ? "move" : "copy";
    setDropTarget(folder);
  };

  const onDrop = async (e: React.DragEvent, folder: string) => {
    if (!canEdit) return;
    e.preventDefault();
    e.stopPropagation();
    setDropTarget(null);
    const moving = e.dataTransfer.getData(DRAG_TYPE);
    if (moving) {
      const [type, path] = [moving.slice(0, moving.indexOf(":")), moving.slice(moving.indexOf(":") + 1)];
      const name = path.slice(path.lastIndexOf("/") + 1);
      const target = folder ? `${folder}/${name}` : name;
      if (target === path || folder === path || folder.startsWith(`${path}/`)) return;
      if (type === "folder") await run(props.onRenameFolder(path, target));
      else {
        const file = files.find((f) => f.path === path);
        if (file) await run(props.onRenameFile(file, target));
      }
      return;
    }
    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length) props.onUpload(dropped, folder);
  };

  // --- Rows ------------------------------------------------------------------

  const renderEditor = (depth: number) => {
    if (!editing) return null;
    const initial =
      editing.mode === "rename-file"
        ? editing.file.path.slice(editing.file.path.lastIndexOf("/") + 1)
        : editing.mode === "rename-folder"
          ? editing.folder.slice(editing.folder.lastIndexOf("/") + 1)
          : editing.mode === "new-file"
            ? "chapter.tex"
            : "figures";
    return (
      <InlineName
        depth={depth}
        initial={initial}
        label={
          editing.mode === "new-file"
            ? "New file name"
            : editing.mode === "new-folder"
              ? "New folder name"
              : "New name"
        }
        onCancel={() => setEditing(null)}
        onSubmit={async (name) => {
          const e = editing;
          const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
          const join = (dir: string, n: string) => (dir ? `${dir}/${n}` : n);
          let err: string | null;
          if (e.mode === "new-file") {
            const path = join(e.folder, name);
            err = pathProblem(path) ?? (await props.onCreateFile(path));
          } else if (e.mode === "new-folder") {
            const path = join(e.folder, name);
            err = pathProblem(path, { folder: true }) ?? (await props.onCreateFolder(path));
          } else if (e.mode === "rename-file") {
            const path = join(dirOf(e.file.path), name);
            err = path === e.file.path ? null : (pathProblem(path) ?? (await props.onRenameFile(e.file, path)));
          } else {
            const path = join(dirOf(e.folder), name);
            err = path === e.folder ? null : (pathProblem(path, { folder: true }) ?? (await props.onRenameFolder(e.folder, path)));
          }
          if (!err) setEditing(null);
          return err;
        }}
      />
    );
  };

  const renderNodes = (nodes: Node[], depth: number, folder: string): React.ReactNode => (
    <>
      {editing && (editing.mode === "new-file" || editing.mode === "new-folder") && editing.folder === folder
        ? renderEditor(depth)
        : null}
      {nodes.map((n) => {
        if (n.type === "folder") {
          const open = !collapsed.has(n.path);
          if (editing?.mode === "rename-folder" && editing.folder === n.path) {
            return <li key={`d:${n.path}`}>{renderEditor(depth)}</li>;
          }
          return (
            <li key={`d:${n.path}`}>
              <div
                className={cx(
                  "group relative flex items-center rounded-lg pr-1 text-sm",
                  dropTarget === n.path ? "bg-accent-wash ring-1 ring-accent/30" : "hover:bg-line/40",
                )}
                draggable={canEdit}
                onDragStart={(e) => e.dataTransfer.setData(DRAG_TYPE, `folder:${n.path}`)}
                onDragOver={(e) => onDragOver(e, n.path)}
                onDragLeave={() => setDropTarget(null)}
                onDrop={(e) => void onDrop(e, n.path)}
              >
                <button
                  type="button"
                  onClick={() => toggle(n.path)}
                  aria-expanded={open}
                  className={cx("flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left text-ink-soft", pad(FOLDER_PAD, depth))}
                >
                  <span aria-hidden="true" className="w-3 text-[10px] text-muted">
                    {open ? "▾" : "▸"}
                  </span>
                  <FolderIcon open={open} />
                  <span className="truncate font-medium">{n.name}</span>
                </button>
                {canEdit ? (
                  <RowMenu
                    id={`d:${n.path}`}
                    open={menu === `d:${n.path}`}
                    onToggle={() => setMenu(menu === `d:${n.path}` ? null : `d:${n.path}`)}
                    items={[
                      { label: "New file here", run: () => setEditing({ mode: "new-file", folder: n.path }) },
                      { label: "New folder here", run: () => setEditing({ mode: "new-folder", folder: n.path }) },
                      { label: "Upload here", run: () => startUpload(n.path) },
                      { label: "Rename", run: () => setEditing({ mode: "rename-folder", folder: n.path }) },
                      { label: "Move to bin", danger: true, run: () => void run(props.onDeleteFolder(n.path)) },
                    ]}
                    onPick={() => setMenu(null)}
                  />
                ) : null}
              </div>
              {open ? <ul>{renderNodes(n.children, depth + 1, n.path)}</ul> : null}
            </li>
          );
        }
        const f = n.file;
        if (editing?.mode === "rename-file" && editing.file.id === f.id) {
          return <li key={f.id}>{renderEditor(depth)}</li>;
        }
        const isMain = f.path === mainFile;
        const items = [
          { label: "Rename", run: () => setEditing({ mode: "rename-file", file: f }) },
          ...(isOwner && f.path.endsWith(".tex") && !isMain
            ? [{ label: "Set as main file", run: () => void run(props.onSetMain(f.path)) }]
            : []),
          { label: "Download", href: props.downloadUrl(f) },
          ...(!isMain ? [{ label: "Move to bin", danger: true, run: () => void run(props.onDeleteFile(f)) }] : []),
        ];
        return (
          <li key={f.id}>
            <div
              className={cx(
                "group relative flex items-center rounded-lg pr-1 text-sm",
                f.id === activeId ? "bg-ink-soft text-paper shadow-sm" : "text-ink hover:bg-line/40",
              )}
              draggable={canEdit}
              onDragStart={(e) => e.dataTransfer.setData(DRAG_TYPE, `file:${f.path}`)}
            >
              <button
                type="button"
                onClick={() => props.onOpen(f)}
                className={cx("flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left", pad(FILE_PAD, depth))}
                title={`${f.path} · ${formatSize(f.size)}`}
                aria-current={f.id === activeId ? "true" : undefined}
              >
                <FileIcon path={f.path} active={f.id === activeId} />
                <span className="truncate">{n.name}</span>
                {isMain ? (
                  <span
                    className={cx(
                      "ml-1 shrink-0 rounded-full px-1.5 text-[10px] font-semibold uppercase tracking-wide",
                      f.id === activeId ? "bg-paper/20 text-paper" : "bg-accent-wash text-accent",
                    )}
                  >
                    main
                  </span>
                ) : null}
                {dirty.has(f.id) ? (
                  <span aria-label="unsaved" className="ml-1 h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-60" />
                ) : null}
              </button>
              {canEdit ? (
                <RowMenu
                  id={f.id}
                  dark={f.id === activeId}
                  open={menu === f.id}
                  onToggle={() => setMenu(menu === f.id ? null : f.id)}
                  items={items}
                  onPick={() => setMenu(null)}
                />
              ) : null}
            </div>
          </li>
        );
      })}
    </>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 border-b border-line/60 px-3 py-2">
        <h2 className="mr-auto font-display text-[15px] font-semibold">Files</h2>
        {canEdit ? (
          <>
            <IconButton label="New file" onClick={() => setEditing({ mode: "new-file", folder: "" })}>
              <path d="M5 2.5h6l4 4v11H5z M11 2.5v4h4 M10 10v5 M7.5 12.5h5" />
            </IconButton>
            <IconButton label="New folder" onClick={() => setEditing({ mode: "new-folder", folder: "" })}>
              <path d="M2.5 5.5h5l1.5 2h8.5v9h-15z M10 10v5 M7.5 12.5h5" />
            </IconButton>
            <IconButton label="Upload files" onClick={() => startUpload("")} busy={props.uploading}>
              <path d="M10 13V3.5 M6 7.5l4-4 4 4 M3.5 13v3.5h13V13" />
            </IconButton>
          </>
        ) : null}
        <input
          ref={uploadInput}
          type="file"
          multiple
          accept={ACCEPT}
          className="hidden"
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (picked.length) props.onUpload(picked, uploadFolder.current);
          }}
        />
      </div>

      {notice ? (
        <p role="alert" className="mx-3 mt-2 rounded-lg bg-accent-wash/80 px-2.5 py-1.5 text-xs text-accent">
          {notice}{" "}
          <button type="button" className="font-semibold underline" onClick={() => setNotice(null)}>
            OK
          </button>
        </p>
      ) : null}

      <div
        className={cx(
          "min-h-0 flex-1 overflow-y-auto px-1.5 py-2",
          dropTarget === "" && "bg-accent-wash/40 ring-1 ring-inset ring-accent/20",
        )}
        onDragOver={(e) => onDragOver(e, "")}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDropTarget(null);
        }}
        onDrop={(e) => void onDrop(e, "")}
      >
        <ul aria-label="Project files">{renderNodes(tree, 0, "")}</ul>
        {canEdit ? (
          <p className="mt-4 px-3 text-[11px] leading-relaxed text-muted">
            Drag files here to upload, or drag a file onto a folder to move it.
          </p>
        ) : null}
      </div>

      <div className="border-t border-line/60">
        <button
          type="button"
          className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium text-muted hover:text-ink"
          aria-expanded={binOpen}
          onClick={() => {
            setBinOpen((o) => !o);
            if (!binOpen) props.onShowBin();
          }}
        >
          <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <path d="M4 6h12 M8 6V4h4v2 M5.5 6l.8 10.5h7.4L14.5 6" />
          </svg>
          Deleted files
          <span className="ml-auto">{binOpen ? "Hide" : "Show"}</span>
        </button>
        {binOpen ? (
          <div className="max-h-40 overflow-y-auto px-2 pb-2">
            {props.bin === null ? (
              <p className="px-2 py-1 text-xs text-muted">Loading…</p>
            ) : props.bin.length === 0 ? (
              <p className="px-2 py-1 text-xs text-muted">Nothing here. Deleted files stay for 30 days.</p>
            ) : (
              <ul className="space-y-0.5">
                {props.bin.map((b) => (
                  <li key={b.id} className="flex items-center gap-2 rounded-lg px-2 py-1 text-xs hover:bg-line/40">
                    <span className="min-w-0 flex-1 truncate text-ink-soft" title={b.path}>
                      {b.path}
                    </span>
                    {canEdit ? (
                      <button type="button" className="font-semibold text-accent hover:underline" onClick={() => void run(props.onRestore(b))}>
                        Restore
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function InlineName({
  depth,
  initial,
  label,
  onSubmit,
  onCancel,
}: {
  depth: number;
  initial: string;
  label: string;
  onSubmit(name: string): Promise<string | null>;
  onCancel(): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    const dot = initial.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial]);
  return (
    <form
      className={cx("py-0.5 pr-1", pad(FOLDER_PAD, depth))}
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        setError(await onSubmit(input.current?.value.trim() ?? ""));
        setBusy(false);
      }}
    >
      <input
        ref={input}
        defaultValue={initial}
        aria-label={label}
        disabled={busy}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
        onBlur={(e) => {
          if (!e.currentTarget.value.trim() || e.currentTarget.value.trim() === initial) onCancel();
        }}
        className="w-full rounded-md border border-ink-soft/40 bg-surface px-2 py-1 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-ink-soft/20"
      />
      {error ? <p className="mt-1 text-[11px] text-accent">{error}</p> : null}
    </form>
  );
}

function RowMenu({
  id,
  open,
  dark,
  items,
  onToggle,
  onPick,
}: {
  id: string;
  open: boolean;
  dark?: boolean;
  items: { label: string; run?: () => void; href?: string; danger?: boolean }[];
  onToggle(): void;
  onPick(): void;
}) {
  return (
    <div className="relative" data-binder-menu>
      <button
        type="button"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? `menu-${id}` : undefined}
        onClick={onToggle}
        className={cx(
          "rounded-md px-1.5 py-0.5 text-base leading-none opacity-0 focus:opacity-100 group-hover:opacity-100",
          open && "opacity-100",
          dark ? "text-paper/80 hover:bg-paper/15" : "text-muted hover:bg-line/60",
        )}
      >
        ⋯
      </button>
      {open ? (
        <ul
          id={`menu-${id}`}
          role="menu"
          className="absolute right-0 top-7 z-20 min-w-40 rounded-xl border border-line bg-surface p-1 text-sm text-ink shadow-xl shadow-ink-soft/10"
        >
          {items.map((it) => (
            <li key={it.label} role="none">
              {it.href ? (
                <a
                  role="menuitem"
                  href={it.href}
                  download
                  className="block rounded-lg px-3 py-1.5 hover:bg-paper"
                  onClick={onPick}
                >
                  {it.label}
                </a>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  className={cx(
                    "block w-full rounded-lg px-3 py-1.5 text-left hover:bg-paper",
                    it.danger && "text-accent",
                  )}
                  onClick={() => {
                    onPick();
                    it.run?.();
                  }}
                >
                  {it.label}
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function IconButton({
  label,
  onClick,
  busy,
  children,
}: {
  label: string;
  onClick(): void;
  busy?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      disabled={busy}
      className="rounded-lg p-1.5 text-ink-soft hover:bg-line/50 disabled:opacity-50"
    >
      {busy ? (
        <span className="block h-4 w-4 animate-spin rounded-full border-2 border-current border-r-transparent" />
      ) : (
        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {children}
        </svg>
      )}
    </button>
  );
}

function FolderIcon({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 20 20" className="h-4 w-4 shrink-0 text-[#8a6a3a]" fill="currentColor" aria-hidden="true">
      {open ? (
        <path d="M2 5.5A1.5 1.5 0 0 1 3.5 4h4l1.5 2h7A1.5 1.5 0 0 1 17.5 7.5V8H5.2a1.5 1.5 0 0 0-1.4 1L2 14.5z M4.8 9.5h13.5l-2 6.5H2.6z" opacity=".85" />
      ) : (
        <path d="M2 5.5A1.5 1.5 0 0 1 3.5 4h4l1.5 2h7.5A1.5 1.5 0 0 1 18 7.5v7a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 2 14.5z" opacity=".85" />
      )}
    </svg>
  );
}

function FileIcon({ path, active }: { path: string; active: boolean }) {
  const ext = extensionOf(path);
  const tone =
    ext === "tex" || ext === "ltx"
      ? "text-accent"
      : ext === "bib"
        ? "text-[#2f6b4f]"
        : ext in BINARY_TYPES
          ? "text-[#2f5d7c]"
          : "text-muted";
  const label = ext === "tex" ? "TeX" : ext === "bib" ? "bib" : ext.slice(0, 3);
  return (
    <span
      aria-hidden="true"
      className={cx(
        "inline-flex h-4 w-6 shrink-0 items-center justify-center rounded-[4px] text-[8.5px] font-bold uppercase tracking-tight",
        active ? "bg-paper/20 text-paper" : cx("bg-white/70 ring-1 ring-line", tone),
      )}
    >
      {label}
    </span>
  );
}
