import "server-only";
import { createHmac } from "node:crypto";

export type ForgeFile = { path: string; content: string; encoding?: "utf8" | "base64" };
export type ForgeResult = {
  ok: boolean;
  timedOut: boolean;
  exitCode: number | null;
  ms: number;
  engine: string;
  pdf: string | null; // base64
  synctex?: string | null; // base64 of the gzipped .synctex file
  pdfTooLarge?: number; // bytes, when the PDF was built but is too big to send
  log: string;
};

export class ForgeError extends Error {
  constructor(
    message: string,
    public readonly kind: "unconfigured" | "unreachable" | "busy" | "rejected",
  ) {
    super(message);
  }
}

/**
 * Sends a build to the Forge compile worker. The request is signed with
 * FORGE_SECRET (HMAC-SHA256 over "timestamp.body"), so nobody else on the
 * network can use the worker.
 */
export async function forgeCompile(job: { main: string; engine: string; files: ForgeFile[] }): Promise<ForgeResult> {
  const url = process.env.FORGE_URL;
  const secret = process.env.FORGE_SECRET;
  if (!url || !secret || secret.length < 32) {
    throw new ForgeError("Forge is not configured (FORGE_URL / FORGE_SECRET).", "unconfigured");
  }
  const body = JSON.stringify(job);
  const ts = Date.now().toString();
  const signature = createHmac("sha256", secret).update(`${ts}.`).update(body).digest("hex");

  let res: Response;
  try {
    res = await fetch(new URL("/compile", url), {
      method: "POST",
      headers: { "content-type": "application/json", "x-forge-timestamp": ts, "x-forge-signature": signature },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(270_000),
    });
  } catch {
    throw new ForgeError("Forge can't be reached.", "unreachable");
  }
  if (res.status === 503) throw new ForgeError("Forge is busy.", "busy");
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw new ForgeError(String((detail as { error?: string }).error ?? `HTTP ${res.status}`), "rejected");
  }
  return (await res.json()) as ForgeResult;
}
