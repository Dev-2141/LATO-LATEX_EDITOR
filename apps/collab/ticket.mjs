// Tickets: short-lived, signed passes the web app gives a signed-in user for
// one document. Format: base64url(JSON) "." base64url(HMAC-SHA256).
// The web app (apps/web/lib/collab/ticket.ts) makes them with the same secret.
import { createHmac, timingSafeEqual } from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ROLES = new Set(["owner", "editor", "commenter", "viewer"]);
const MAX_LIFETIME_S = 5 * 60;

export function signTicket(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

/** Returns the ticket's payload, or null if it is forged, malformed or expired. */
export function verifyTicket(token, secret, now = Date.now()) {
  if (typeof token !== "string" || token.length > 2048) return null;
  const dot = token.indexOf(".");
  if (dot < 1 || dot !== token.lastIndexOf(".")) return null;
  const body = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), "base64url");
  const expected = createHmac("sha256", secret).update(body).digest();
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let p;
  try {
    p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!p || typeof p !== "object" || p.v !== 1) return null;
  if (!UUID.test(p.u) || !UUID.test(p.p) || !ROLES.has(p.r)) return null;
  if (!(p.f === "presence" || UUID.test(p.f))) return null;
  if (p.f !== "presence" && !UUID.test(p.g)) return null;
  if (typeof p.n !== "string" || p.n.length > 80) return null;
  if (!Number.isInteger(p.c) || p.c < 0 || p.c > 7) return null;
  const nowS = Math.floor(now / 1000);
  if (!Number.isInteger(p.exp) || p.exp < nowS || p.exp > nowS + MAX_LIFETIME_S) return null;
  return { user: p.u, name: p.n, project: p.p, file: p.f, gen: p.g ?? null, role: p.r, color: p.c };
}
