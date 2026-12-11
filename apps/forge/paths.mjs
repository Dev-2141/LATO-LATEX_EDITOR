import { posix } from "node:path";

/** Validates a project-relative path: "chapters/intro.tex" yes, "../x", "/etc/x" no. */
export function safeRelativePath(p) {
  if (typeof p !== "string" || p.length === 0 || p.length > 200) return null;
  if (p.includes("\\") || p.includes("\0") || p.startsWith("/")) return null;
  if (!/^[A-Za-z0-9._\-/ ]+$/.test(p)) return null;
  const norm = posix.normalize(p);
  if (norm !== p || norm.startsWith("..") || norm.split("/").some((s) => s === ".." || s === "" || s.startsWith(".")))
    return null;
  return norm;
}
