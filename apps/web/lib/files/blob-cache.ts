import "server-only";

/**
 * A small in-memory cache of file bytes (base64) for builds, so a project's
 * images aren't read from the database on every build. Keys include the
 * project id; callers only look up hashes that the user's own, RLS-checked
 * file list just returned, so the cache never widens what anyone can read.
 */
const MAX_BYTES = 256 * 1024 * 1024;
const store = new Map<string, string>();
let used = 0;

const key = (projectId: string, sha: string) => `${projectId}:${sha}`;

export function cacheGet(projectId: string, sha: string) {
  const k = key(projectId, sha);
  const v = store.get(k);
  if (v !== undefined) {
    // Refresh its place: Map keeps insertion order, oldest first.
    store.delete(k);
    store.set(k, v);
  }
  return v;
}

export function cachePut(projectId: string, sha: string, b64: string) {
  if (b64.length > MAX_BYTES / 4) return;
  const k = key(projectId, sha);
  if (store.has(k)) return;
  store.set(k, b64);
  used += b64.length;
  for (const [oldKey, oldVal] of store) {
    if (used <= MAX_BYTES) break;
    store.delete(oldKey);
    used -= oldVal.length;
  }
}
