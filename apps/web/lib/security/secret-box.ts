import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Encrypts small secrets (Git access tokens) before they go into the
 * database, with AES-256-GCM and a key that lives only in the web server's
 * environment (LATO_SECRET_KEY, 32 random bytes, base64). A copy of the
 * database alone is not enough to use them.
 *
 * `context` (for example "git:<user id>:github.com") is bound in as
 * additional data, so a ciphertext copied to another user's row or another
 * host won't decrypt.
 */
function key(): Buffer {
  const raw = process.env.LATO_SECRET_KEY ?? "";
  const k = Buffer.from(raw, "base64");
  if (k.length !== 32) throw new Error("LATO_SECRET_KEY must be 32 random bytes in base64 (openssl rand -base64 32).");
  return k;
}

const b64u = (b: Buffer) => b.toString("base64url");

export function sealSecret(plain: string, context: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  c.setAAD(Buffer.from(context, "utf8"));
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1.${b64u(iv)}.${b64u(body)}.${b64u(c.getAuthTag())}`;
}

export function openSecret(sealed: string, context: string): string | null {
  const m = /^v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(sealed);
  if (!m) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(m[1], "base64url"));
    d.setAAD(Buffer.from(context, "utf8"));
    d.setAuthTag(Buffer.from(m[3], "base64url"));
    return Buffer.concat([d.update(Buffer.from(m[2], "base64url")), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export const secretsConfigured = () => {
  try {
    key();
    return true;
  } catch {
    return false;
  }
};
