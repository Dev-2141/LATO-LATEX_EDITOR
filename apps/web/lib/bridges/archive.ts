/**
 * Reading project archives (.zip) and tidying a set of incoming files before
 * they become project files. Shared by zip import and Git pull. Pure code.
 *
 * Defences: a cap on entries, on each file's size and on the total size
 * (taken from the archive's own headers before anything is unpacked, and the
 * unpacker never writes past the declared size, so a "zip bomb" can't grow);
 * paths are rebuilt segment by segment, so "../", absolute paths, drive
 * letters and odd characters can't escape or sneak through.
 */
import { unzipSync } from "fflate";
import { MAX_BINARY_BYTES, MAX_TEXT_BYTES, checkContent, extensionOf, kindForPath, pathProblem } from "@/lib/files/kinds";

export const ARCHIVE_LIMITS = {
  /** Biggest .zip accepted, in bytes. */
  zipBytes: 100 * 1024 * 1024,
  entries: 2000,
  /** Total unpacked size. */
  totalBytes: 300 * 1024 * 1024,
  /** A file that unpacks to more than this many times its packed size is refused. */
  ratio: 200,
};

export type Incoming = { path: string; bytes: Uint8Array };
export type Skipped = { path: string; reason: string };
export type ReadyFile = { path: string } & ({ kind: "text"; text: string } | { kind: "binary"; bytes: Uint8Array; mime: string });

/** Files LaTeX makes while building: left out quietly, they're rebuilt anyway. */
const BUILD_OUTPUT = new Set(["aux", "log", "out", "toc", "lof", "lot", "bbl", "blg", "fls", "fdb_latexmk", "synctex", "gz", "nav", "snm", "vrb", "idx", "ind", "ilg", "glo", "gls", "glg", "xdv", "dvi", "run", "bcf", "xml"]);
const JUNK = /(^|\/)(__MACOSX|\.git|\.svn|\.DS_Store|Thumbs\.db|desktop\.ini)(\/|$)/i;

/**
 * Unpacks a .zip. Throws a friendly message when the archive itself is
 * unacceptable; individual files that can't be used are listed as skipped.
 */
export function readZip(zip: Uint8Array, limits = ARCHIVE_LIMITS): { files: Incoming[]; skipped: Skipped[] } {
  if (zip.length > limits.zipBytes) throw new Error(`That archive is over ${Math.round(limits.zipBytes / 1024 / 1024)} MB.`);
  if (!(zip[0] === 0x50 && zip[1] === 0x4b)) throw new Error("That isn't a .zip file.");
  const skipped: Skipped[] = [];
  let entries = 0;
  let total = 0;
  let tooBig: string | null = null;
  let out: Record<string, Uint8Array>;
  try {
    out = unzipSync(zip, {
      filter(f) {
        if (f.name.endsWith("/")) return false;
        entries++;
        if (entries > limits.entries) {
          tooBig = `That archive has more than ${limits.entries} files.`;
          return false;
        }
        const ext = extensionOf(f.name);
        if (JUNK.test(f.name) || BUILD_OUTPUT.has(ext) || /\.synctex\.gz$/i.test(f.name)) return false;
        if (!kindForPath(f.name)) {
          skipped.push({ path: f.name.slice(0, 200), reason: "file type not supported" });
          return false;
        }
        const cap = kindForPath(f.name) === "text" ? MAX_TEXT_BYTES : MAX_BINARY_BYTES;
        if (f.originalSize > cap) {
          skipped.push({ path: f.name.slice(0, 200), reason: `larger than ${Math.round(cap / 1024 / 1024)} MB` });
          return false;
        }
        if (f.size > 0 && f.originalSize / f.size > limits.ratio && f.originalSize > 1024 * 1024) {
          skipped.push({ path: f.name.slice(0, 200), reason: "compressed suspiciously well (possible zip bomb)" });
          return false;
        }
        total += f.originalSize;
        if (total > limits.totalBytes) {
          tooBig = `That archive unpacks to more than ${Math.round(limits.totalBytes / 1024 / 1024)} MB.`;
          return false;
        }
        return true;
      },
    });
  } catch {
    throw new Error("That archive is damaged or uses a format LATO can't read (encrypted zips aren't supported).");
  }
  if (tooBig) throw new Error(tooBig);
  return { files: Object.entries(out).map(([path, bytes]) => ({ path, bytes })), skipped };
}

/** Rebuilds a path from safe segments, or returns null. */
export function safePath(raw: string): string | null {
  const parts = raw
    .replace(/\\/g, "/")
    .split("/")
    .filter((p) => p && p !== ".");
  if (parts.some((p) => p === "..")) return null;
  if (parts.length && /^[A-Za-z]:$/.test(parts[0])) return null;
  const cleaned = parts.map((p) =>
    p
      .normalize("NFKD")
      .replace(/[^\x20-\x7e]/g, "")
      .replace(/[^A-Za-z0-9._ -]/g, "-")
      .replace(/^[.\s]+/, "")
      .trim(),
  );
  if (cleaned.some((p) => !p)) return null;
  const path = cleaned.join("/");
  // Lower-case the extension so .PNG and .png behave the same.
  const ext = extensionOf(path);
  const fixed = ext ? `${path.slice(0, path.length - ext.length)}${ext}` : path;
  return pathProblem(fixed) ? null : fixed;
}

/** Many archives wrap everything in one folder ("paper-main/…"); drop it. */
export function stripCommonFolder(paths: string[]): (p: string) => string {
  if (paths.length === 0) return (p) => p;
  const first = paths[0].split("/")[0];
  const shared = paths.every((p) => p.includes("/") && p.split("/")[0] === first);
  return shared ? (p) => p.slice(first.length + 1) : (p) => p;
}

/**
 * Turns incoming files into project files: safe paths, real types checked
 * (images must really be images, text must be UTF-8), duplicates dropped.
 */
export function prepareFiles(incoming: Incoming[], options: { keepTopFolder?: boolean } = {}): { ready: ReadyFile[]; skipped: Skipped[] } {
  const skipped: Skipped[] = [];
  const named: Incoming[] = [];
  for (const f of incoming) {
    const p = safePath(f.path);
    if (!p) skipped.push({ path: f.path.slice(0, 200), reason: "name not allowed" });
    else named.push({ path: p, bytes: f.bytes });
  }
  // A whole project often comes wrapped in one folder; a zip dropped into a
  // project keeps its folders as they are.
  const strip = options.keepTopFolder ? (p: string) => p : stripCommonFolder(named.map((f) => f.path));
  const ready: ReadyFile[] = [];
  const seen = new Set<string>();
  for (const f of named) {
    const path = strip(f.path);
    const key = path.toLowerCase();
    if (seen.has(key)) {
      skipped.push({ path, reason: "same name as another file" });
      continue;
    }
    const checked = checkContent(path, f.bytes);
    if ("problem" in checked) {
      skipped.push({ path, reason: checked.problem.replace(/\.$/, "").toLowerCase() });
      continue;
    }
    seen.add(key);
    ready.push(checked.kind === "text" ? { path, kind: "text", text: checked.text } : { path, kind: "binary", bytes: f.bytes, mime: checked.mime });
  }
  ready.sort((a, b) => a.path.localeCompare(b.path));
  return { ready, skipped };
}

const stripTexComments = (t: string) => t.replace(/(^|[^\\])%.*$/gm, "$1");

/** The file most likely to be the one to build. */
export function guessMain(files: ReadyFile[]): string | null {
  const roots = files
    .filter((f): f is ReadyFile & { kind: "text" } => f.kind === "text" && extensionOf(f.path) === "tex")
    .filter((f) => {
      const t = stripTexComments(f.text);
      return /\\documentclass\s*(\[[^\]]*\])?\s*\{/.test(t) && /\\begin\s*\{document\}/.test(t);
    });
  if (roots.length === 0) return null;
  const score = (p: string) => {
    const base = p.slice(p.lastIndexOf("/") + 1).toLowerCase();
    const depth = p.split("/").length - 1;
    return (base === "main.tex" ? 0 : ["paper.tex", "thesis.tex", "report.tex", "article.tex", "document.tex"].includes(base) ? 1 : 2) * 100 + depth * 10 + p.length / 100;
  };
  return roots.map((f) => f.path).sort((a, b) => score(a) - score(b))[0];
}

/** pdfLaTeX unless the main file clearly needs another engine. */
export function guessEngine(mainText: string): "pdflatex" | "xelatex" | "lualatex" {
  const t = stripTexComments(mainText);
  if (/\\usepackage(\[[^\]]*\])?\{[^}]*\b(luacode|luatextra|lua-visual-debug)\b/.test(t) || /\\directlua\b/.test(t)) return "lualatex";
  if (/\\usepackage(\[[^\]]*\])?\{[^}]*\b(fontspec|xeCJK|polyglossia|unicode-math)\b/.test(t)) return "xelatex";
  return "pdflatex";
}
