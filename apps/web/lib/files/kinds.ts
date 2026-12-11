/**
 * Which files a project may hold, and how to recognise them. Shared by the
 * browser (for early feedback) and the server (which decides). Pure code.
 */

export const MAX_TEXT_BYTES = 2 * 1024 * 1024;
export const MAX_BINARY_BYTES = 25 * 1024 * 1024;
export const MAX_UPLOAD_REQUEST_BYTES = 60 * 1024 * 1024;
export const MAX_PATH = 200;

/** Editable source files, stored as text. */
export const TEXT_EXTENSIONS = new Set([
  "tex", "ltx", "sty", "cls", "bib", "bst", "bbx", "cbx", "lbx", "dbx", "cfg", "def", "clo", "fd",
  "ist", "txt", "md", "csv", "tsv", "dat", "tikz", "pgf",
]);

/** Files stored as bytes. Each has a signature we check, never trusting the name alone. */
export const BINARY_TYPES: Record<string, { mime: string; inline: boolean; magic: (b: Uint8Array) => boolean }> = {
  png: { mime: "image/png", inline: true, magic: (b) => starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  jpg: { mime: "image/jpeg", inline: true, magic: (b) => starts(b, [0xff, 0xd8, 0xff]) },
  jpeg: { mime: "image/jpeg", inline: true, magic: (b) => starts(b, [0xff, 0xd8, 0xff]) },
  pdf: { mime: "application/pdf", inline: false, magic: (b) => starts(b, [0x25, 0x50, 0x44, 0x46, 0x2d]) },
  ttf: { mime: "font/ttf", inline: false, magic: (b) => starts(b, [0x00, 0x01, 0x00, 0x00]) || starts(b, [0x74, 0x72, 0x75, 0x65]) },
  otf: { mime: "font/otf", inline: false, magic: (b) => starts(b, [0x4f, 0x54, 0x54, 0x4f]) },
};

function starts(b: Uint8Array, sig: number[]) {
  return b.length >= sig.length && sig.every((v, i) => b[i] === v);
}

export function extensionOf(path: string) {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

export type FileKind = "text" | "binary";

export function kindForPath(path: string): FileKind | null {
  const ext = extensionOf(path);
  if (TEXT_EXTENSIONS.has(ext)) return "text";
  if (ext in BINARY_TYPES) return "binary";
  return null;
}

const SEGMENT = /^[A-Za-z0-9_ -][A-Za-z0-9._ -]*$/;

/**
 * Checks a project path such as "chapters/intro.tex". Returns a friendly
 * problem, or null when it's fine. Mirrors the database rule.
 */
export function pathProblem(path: string, { folder = false } = {}): string | null {
  if (!path) return "Give it a name.";
  if (path.length > MAX_PATH) return "That name is too long.";
  const parts = path.split("/");
  for (const p of parts) {
    if (!p) return "Names can't be empty or contain “//”.";
    if (p.startsWith(".")) return "Names can't start with a dot.";
    if (!SEGMENT.test(p)) return "Use letters, numbers, spaces, dots, dashes and underscores only.";
  }
  if (!folder && !kindForPath(path)) {
    return "That file type isn't supported. Use .tex, .bib, .sty, .cls, .png, .jpg, .pdf, .ttf, .otf and similar.";
  }
  return null;
}

/** Turns an uploaded file's name into a safe path segment, or null. */
export function cleanUploadName(name: string): string | null {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .normalize("NFKD")
    .replace(/[^\x20-\x7e]/g, "")
    .replace(/[^A-Za-z0-9._ -]/g, "-")
    .replace(/^[.\s-]+/, "")
    .trim()
    .slice(-120);
  if (!cleaned || !kindForPath(cleaned)) return null;
  // Lower-case the extension so .PNG and .png behave the same.
  const ext = extensionOf(cleaned);
  return `${cleaned.slice(0, cleaned.length - ext.length)}${ext}`;
}

/** Validates bytes for a path. Returns the mime type for binaries, or a problem. */
export function checkContent(
  path: string,
  bytes: Uint8Array,
): { kind: "text"; text: string } | { kind: "binary"; mime: string } | { problem: string } {
  const kind = kindForPath(path);
  if (!kind) return { problem: "That file type isn't supported." };
  if (kind === "text") {
    if (bytes.length > MAX_TEXT_BYTES) return { problem: "Text files can be up to 2 MB." };
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return { problem: "This file isn't valid UTF-8 text." };
    }
    if (text.includes("\0")) return { problem: "This file isn't plain text." };
    return { kind: "text", text: text.replace(/^﻿/, "") };
  }
  const type = BINARY_TYPES[extensionOf(path)];
  if (bytes.length === 0) return { problem: "The file is empty." };
  if (bytes.length > MAX_BINARY_BYTES) return { problem: "Files can be up to 25 MB." };
  if (!type.magic(bytes)) return { problem: `This doesn't look like a real .${extensionOf(path)} file.` };
  return { kind: "binary", mime: type.mime };
}

export function isImagePath(path: string) {
  const t = BINARY_TYPES[extensionOf(path)];
  return Boolean(t?.inline);
}

/** Every folder that contains a path, e.g. "a/b/c.tex" → ["a", "a/b"]. */
export function parentFolders(path: string) {
  const parts = path.split("/");
  const out: string[] = [];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join("/"));
  return out;
}

/** Postgres errors from our own triggers are safe to show; others are not. */
export function friendlyDbError(err: { code?: string; message?: string } | null | undefined, fallback: string) {
  if (!err) return fallback;
  if (err.code === "23505") return "A file with that name already exists here.";
  if (err.code === "42501") return "You don't have permission to change this project.";
  if ((err.code === "22023" || err.code === "54000") && err.message) {
    const m = err.message.replace(/^ERROR:\s*/, "");
    return m.charAt(0).toUpperCase() + m.slice(1) + (m.endsWith(".") ? "" : ".");
  }
  return fallback;
}
