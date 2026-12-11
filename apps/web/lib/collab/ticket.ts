import "server-only";
import { createHmac } from "node:crypto";

export type Role = "owner" | "editor" | "commenter" | "viewer";

/** Colour slot (0-7) for a person's cursor; the same person always gets the same colour. */
export function colorSlot(userId: string) {
  let h = 0;
  for (const ch of userId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 8;
}

/**
 * A short-lived pass for one live document. The collab service checks the
 * signature (apps/collab/ticket.mjs) and lets the holder in with this role.
 */
export function signTicket(
  secret: string,
  t: { userId: string; name: string; projectId: string; file: string; gen: string | null; role: Role },
  lifetimeSeconds = 90,
) {
  const payload = {
    v: 1,
    u: t.userId,
    n: t.name.slice(0, 80),
    p: t.projectId,
    f: t.file,
    g: t.gen,
    r: t.role,
    c: colorSlot(t.userId),
    exp: Math.floor(Date.now() / 1000) + lifetimeSeconds,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}
