// Pair-write: LATO's live co-editing service.
//
// Browsers connect over WebSocket with a short-lived ticket from the web app.
// Each text file is one shared Yjs document named "<project>/<file>"; one more
// document per project, "<project>/presence", carries who is online and small
// "something changed" pings (no content). Editors and owners can change text;
// commenters and viewers get read-only connections. Text is saved to the
// database through three narrow functions, as the person who typed it.
import { Server } from "@hocuspocus/server";
import * as Y from "yjs";
import { makeDb } from "./db.mjs";
import { applyText, mergeOutsideChange } from "./merge.mjs";
import { verifyTicket } from "./ticket.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const RECHECK_MS = Number(process.env.COLLAB_RECHECK_MS ?? 30_000);
const WRITERS = new Set(["owner", "editor"]);

function need(name, minLength = 1) {
  const v = process.env[name]?.trim();
  if (!v || v.length < minLength) {
    console.error(`Set ${name}${minLength > 1 ? ` (at least ${minLength} characters)` : ""}.`);
    process.exit(2);
  }
  return v;
}

const ticketSecret = need("COLLAB_TICKET_SECRET", 32);
const db = makeDb({
  url: need("SUPABASE_URL"),
  key: need("SUPABASE_PUBLISHABLE_KEY"),
  secret: need("COLLAB_DB_SECRET", 32),
});
const allowedOrigins = new Set(
  need("COLLAB_ALLOWED_ORIGINS")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean),
);
const port = Number(process.env.PORT ?? 1234);
const log = (...a) => console.log(new Date().toISOString(), ...a);

/** Per-document bookkeeping for files: what the database last saw. */
const meta = new Map();
/** One save at a time per document. */
const chains = new Map();
function serial(name, fn) {
  const prev = chains.get(name) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  chains.set(name, next);
  next.finally(() => chains.get(name) === next && chains.delete(name));
  return next;
}

function parseName(name) {
  const [project, file, extra] = String(name).split("/");
  if (extra !== undefined || !UUID.test(project ?? "")) return null;
  if (file === "presence") return { project, file };
  return UUID.test(file ?? "") ? { project, file } : null;
}

const SERVER = "lato-collab";

function closeAll(document, filter, reason) {
  for (const conn of document.connections.keys()) {
    if (filter(conn)) {
      try {
        conn.sendStateless(JSON.stringify({ t: "closed", reason }));
      } catch {
        /* already gone */
      }
      conn.close({ code: 4403, reason });
    }
  }
}

/**
 * Saves a file's shared document. Handles the database's answers:
 *  ok        saved (as the last person who typed)
 *  conflict  someone changed the file outside the live session: merge, retry
 *  forbidden the last typist lost edit rights: their connections are closed
 *  stale/gone the shared state was rebuilt or the file deleted: everyone reloads
 */
async function storeFile(name, document, { force = false } = {}) {
  const m = meta.get(name);
  if (!m) return { ok: true };
  return serial(name, async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const ytext = document.getText("content");
      const text = ytext.toString();
      if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) {
        document.broadcastStateless(JSON.stringify({ t: "too_large" }));
        return { ok: false, reason: "too_large" };
      }
      const state = Y.encodeStateAsUpdate(document);
      if (!force && text === m.storedText && m.storedStateLength === state.length) return { ok: true, version: m.version };
      const writer = m.lastWriter ?? m.anyWriter ?? "00000000-0000-0000-0000-000000000000";
      const res = await db.store({
        file: m.file,
        gen: m.gen,
        user: writer,
        state: Buffer.from(state).toString("base64"),
        content: text,
        baseVersion: m.version,
      });
      if (res.status === "ok") {
        m.version = res.version;
        m.storedText = text;
        m.storedStateLength = state.length;
        m.baseState = state;
        return { ok: true, version: res.version };
      }
      if (res.status === "conflict") {
        log("merging an outside change into", name);
        mergeOutsideChange(document, m.baseState, res.content, SERVER);
        // The merged text now contains their change; the database is at res.version.
        m.version = res.version;
        m.storedText = res.content;
        m.storedStateLength = -1;
        m.baseState = Y.encodeStateAsUpdate(document);
        force = false;
        continue;
      }
      if (res.status === "forbidden") {
        const lost = writer;
        log("writer lost access", name);
        closeAll(document, (c) => c.context?.user === lost, "access changed");
        if (m.lastWriter === lost) m.lastWriter = null;
        if (m.anyWriter === lost) m.anyWriter = null;
        return { ok: false, reason: "forbidden" };
      }
      if (res.status === "stale" || res.status === "gone") {
        closeAll(document, () => true, res.status === "gone" ? "file deleted" : "reload");
        meta.delete(name);
        return { ok: false, reason: res.status };
      }
      return { ok: false, reason: "error" };
    }
    return { ok: false, reason: "busy" };
  });
}

// Only these fields of a client's presence are passed on; the name and
// colour always come from the ticket, so nobody can pose as someone else.
function cleanAwareness(state, ctx) {
  const out = { user: { id: ctx.user, name: ctx.name, color: ctx.color, role: ctx.role } };
  const cur = state?.cursor;
  if (cur && typeof cur === "object" && cur.anchor && cur.head) {
    const json = JSON.stringify(cur);
    if (json.length <= 600) out.cursor = cur;
  }
  if (typeof state?.file === "string" && UUID.test(state.file)) out.file = state.file;
  if (typeof state?.mode === "string" && ["edit", "suggest", "view"].includes(state.mode)) out.mode = state.mode;
  return out;
}

const statelessBudget = new WeakMap();
function allowStateless(conn) {
  const now = Date.now();
  const b = statelessBudget.get(conn) ?? { start: now, n: 0 };
  if (now - b.start > 10_000) {
    b.start = now;
    b.n = 0;
  }
  b.n++;
  statelessBudget.set(conn, b);
  return b.n <= 40;
}

const server = new Server({
  name: "lato-pair-write",
  port,
  address: process.env.HOST ?? "0.0.0.0",
  quiet: true,
  stopOnSignals: false,
  timeout: 30_000,
  authenticationTimeout: 10_000,
  debounce: 1500,
  maxDebounce: 8000,
  unloadImmediately: false,
  websocketOptions: { maxPayload: 8 * 1024 * 1024 },

  async onRequest({ request, response }) {
    const ok = request.url === "/health";
    response.writeHead(ok ? 200 : 404, { "content-type": "text/plain", "x-content-type-options": "nosniff" });
    response.end(ok ? "ok" : "not found");
    throw null; // handled: skip the library's default page
  },

  // Refuse cross-site pages before the WebSocket is even opened.
  async onUpgrade({ request, socket }) {
    const origin = String(request.headers.origin ?? "").replace(/\/+$/, "");
    if (!allowedOrigins.has(origin)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      throw null; // handled
    }
  },

  async onConnect({ requestHeaders }) {
    const origin = (requestHeaders.get("origin") ?? "").replace(/\/+$/, "");
    if (!allowedOrigins.has(origin)) throw new Error("origin not allowed");
  },

  async onAuthenticate({ token, documentName, connectionConfig }) {
    const t = verifyTicket(token, ticketSecret);
    const n = parseName(documentName);
    if (!t || !n || t.project !== n.project || t.file !== n.file) throw new Error("not allowed");
    const m = meta.get(documentName);
    if (m && m.gen !== t.gen) throw new Error("stale");
    connectionConfig.readOnly = n.file === "presence" || !WRITERS.has(t.role);
    return t;
  },

  async onLoadDocument({ document, documentName, context }) {
    const n = parseName(documentName);
    if (!n) throw new Error("bad name");
    if (n.file === "presence") return;
    const row = await db.load(n.file);
    if (!row || row.project_id !== n.project) throw new Error("file not found");
    if (row.gen !== context.gen) throw new Error("stale");
    const ytext = document.getText("content");
    const m = {
      file: n.file,
      project: n.project,
      gen: row.gen,
      version: row.version,
      storedText: null,
      storedStateLength: -1,
      baseState: null,
      lastWriter: null,
      anyWriter: WRITERS.has(context.role) ? context.user : null,
    };
    meta.set(documentName, m);
    if (row.state) {
      const base = Buffer.from(row.state, "base64");
      Y.applyUpdate(document, base, SERVER);
      m.baseState = base;
      m.storedText = ytext.toString();
      m.storedStateLength = base.length;
      if (row.state_version !== row.version || ytext.toString() !== row.content) {
        // Changed outside the live session since the state was saved.
        applyText(ytext, row.content, SERVER);
        m.storedText = row.content;
        m.storedStateLength = -1;
      }
    } else {
      // First live session for this file: build the shared state once and
      // save it straight away, so every browser starts from the same history.
      applyText(ytext, row.content, SERVER);
      m.storedText = row.content;
    }
    if (m.storedStateLength === -1) {
      const res = await db.store({
        file: m.file,
        gen: m.gen,
        user: m.anyWriter ?? "00000000-0000-0000-0000-000000000000",
        state: Buffer.from(Y.encodeStateAsUpdate(document)).toString("base64"),
        content: ytext.toString(),
        baseVersion: m.version,
      });
      if (res.status !== "ok") throw new Error(`could not prepare document (${res.status})`);
      m.version = res.version;
      m.baseState = Y.encodeStateAsUpdate(document);
      m.storedStateLength = m.baseState.length;
    }
  },

  async connected({ documentName, context, connection }) {
    const m = meta.get(documentName);
    if (!m) return;
    if (WRITERS.has(context.role)) m.anyWriter = context.user;
    // Someone may have restored or replaced the file while this document sat
    // in memory: check now, so the newcomer never starts from old text.
    const document = connection.document;
    void storeFile(documentName, document, { force: true }).catch((e) => log("refresh failed", e.message));
  },

  async onChange({ documentName, context, transactionOrigin }) {
    const m = meta.get(documentName);
    if (!m || transactionOrigin === SERVER) return;
    if (context?.user && WRITERS.has(context.role)) m.lastWriter = context.user;
  },

  async onStoreDocument({ documentName, document }) {
    if (!meta.has(documentName)) return;
    const res = await storeFile(documentName, document);
    if (!res.ok && res.reason === "error") log("save failed, will retry", documentName);
  },

  async afterUnloadDocument({ documentName }) {
    meta.delete(documentName);
  },

  async beforeHandleAwareness({ states, connection, context }) {
    const ctx = connection?.context ?? context;
    if (!ctx) return;
    for (const [id, st] of states) states.set(id, cleanAwareness(st, ctx));
  },

  async onStateless({ connection, documentName, document, payload }) {
    if (!allowStateless(connection) || payload.length > 300) return;
    let msg;
    try {
      msg = JSON.parse(payload);
    } catch {
      return;
    }
    const n = parseName(documentName);
    if (!n) return;
    if (n.file === "presence") {
      // "Something changed, reload it" pings for notes, files and people.
      if (msg?.t === "notes" && UUID.test(msg.f ?? "")) {
        document.broadcastStateless(JSON.stringify({ t: "notes", f: msg.f, by: connection.context.user }));
      } else if (msg?.t === "files" || msg?.t === "people") {
        document.broadcastStateless(JSON.stringify({ t: msg.t, by: connection.context.user }));
      }
      return;
    }
    if (msg?.t === "flush" && Number.isInteger(msg.id)) {
      const res = meta.has(documentName) ? await storeFile(documentName, document, { force: true }) : { ok: true };
      connection.sendStateless(JSON.stringify({ t: "flushed", id: msg.id, ok: res.ok, version: res.version ?? null, reason: res.reason ?? null }));
    }
  },
});

// Every so often, make sure everyone connected still has the access their ticket said.
async function recheck() {
  const byProject = new Map();
  for (const [name, document] of server.hocuspocus.documents) {
    const n = parseName(name);
    if (!n) continue;
    const list = byProject.get(n.project) ?? [];
    list.push(document);
    byProject.set(n.project, list);
  }
  for (const [project, documents] of byProject) {
    const users = new Set();
    for (const d of documents) for (const c of d.connections.keys()) if (c.context?.user) users.add(c.context.user);
    if (users.size === 0) continue;
    let roles;
    try {
      roles = await db.roles(project, [...users]);
    } catch (e) {
      log("role check failed", e.message);
      continue;
    }
    for (const d of documents) {
      closeAll(d, (c) => c.context && roles.get(c.context.user) !== c.context.role, "access changed");
    }
  }
}
const timer = setInterval(() => void recheck(), RECHECK_MS);
timer.unref();

await server.listen();
log(`Pair-write listening on ${port}; origins: ${[...allowedOrigins].join(", ")}`);

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.once(sig, async () => {
    log(`${sig}: saving open documents`);
    clearInterval(timer);
    await server.destroy();
    process.exit(0);
  });
}
