import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getBlobs } from "@/lib/data/project-files";
import { cacheGet, cachePut } from "./blob-cache";

/**
 * Base64 bytes for the given blob hashes of one project: from the cache when
 * possible, else from the database (8 at a time) with the user's own client.
 * Callers pass only hashes from a file list the user could read. Returns null
 * if the database read fails.
 */
export async function loadBlobs(db: SupabaseClient, projectId: string, shas: string[]) {
  const blobs = new Map<string, string>();
  const missing: string[] = [];
  for (const sha of new Set(shas)) {
    const hit = cacheGet(projectId, sha);
    if (hit) blobs.set(sha, hit);
    else missing.push(sha);
  }
  for (let i = 0; i < missing.length; i += 8) {
    const batch = await getBlobs(db, projectId, missing.slice(i, i + 8));
    if (!batch) return null;
    for (const b of batch) {
      blobs.set(b.sha256, b.b64);
      cachePut(projectId, b.sha256, b.b64);
    }
  }
  return blobs;
}
