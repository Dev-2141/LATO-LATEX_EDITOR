"use client";

import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";

/**
 * Pair-write in the browser: one WebSocket to the collab service, one shared
 * document per open text file, and one presence channel for the project.
 * Each file's document is also kept in this browser (IndexedDB), so typing
 * done while offline survives a closed tab and syncs when the connection
 * comes back.
 */

export type Role = "owner" | "editor" | "commenter" | "viewer";
export type Ticket = { token: string; gen: string | null; role: Role; url: string; color: number };
export type GetTicket = (file: string) => Promise<Ticket | { error: string }>;

export type PeerState = { clientId: number; userId: string; name: string; color: number; role: Role; fileId: string | null; mode: string | null };

export type LiveDoc = {
  fileId: string;
  gen: string;
  role: Role;
  doc: Y.Doc;
  text: Y.Text;
  provider: HocuspocusProvider;
  undo: Y.UndoManager;
  local: IndexeddbPersistence;
};

export type Connection = "connecting" | "connected" | "offline";

type Events = {
  onConnection(state: Connection): void;
  onUnsynced(fileId: string, pending: boolean): void;
  onPresence(peers: PeerState[]): void;
  onPing(msg: { t: string; f?: string; by?: string }): void;
  /** The server closed a document (access changed, file deleted or rebuilt). */
  onClosed(fileId: string | null, reason: string): void;
};

const LOCAL_PREFIX = "lato-live:";

/** Removes every offline copy kept in this browser (used at sign-out). */
export async function clearLocalCopies() {
  if (typeof indexedDB === "undefined" || !("databases" in indexedDB)) return;
  const dbs = await indexedDB.databases();
  await Promise.all(
    dbs
      .filter((d) => d.name?.startsWith(LOCAL_PREFIX))
      .map((d) => new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase(d.name!);
        req.onsuccess = req.onerror = req.onblocked = () => resolve();
      })),
  );
}

export class PairWrite {
  private socket: HocuspocusProviderWebsocket | null = null;
  private presence: HocuspocusProvider | null = null;
  private docs = new Map<string, LiveDoc>();
  private opening = new Map<string, Promise<LiveDoc>>();
  private flushWaiters = new Map<number, (ok: boolean) => void>();
  private flushSeq = 1;
  private destroyed = false;
  private me: { color: number } = { color: 0 };

  constructor(
    private projectId: string,
    private userId: string,
    private getTicket: GetTicket,
    private events: Events,
  ) {}

  private async ticketFor(file: string) {
    const t = await this.getTicket(file);
    if ("error" in t) throw new Error(t.error);
    return t;
  }

  /** Connects the presence channel (and the shared socket). Throws if live editing is unavailable. */
  async start() {
    const first = await this.ticketFor("presence");
    this.me.color = first.color;
    let firstToken: string | null = first.token;
    this.socket = new HocuspocusProviderWebsocket({
      url: first.url,
      maxAttempts: 0, // keep trying while the page is open
      maxDelay: 15_000,
      onStatus: ({ status }) =>
        this.events.onConnection(status === "connected" ? "connected" : status === "connecting" ? "connecting" : "offline"),
    });
    this.presence = new HocuspocusProvider({
      websocketProvider: this.socket,
      name: `${this.projectId}/presence`,
      document: new Y.Doc(),
      token: async () => {
        if (firstToken) {
          const t = firstToken;
          firstToken = null;
          return t;
        }
        return (await this.ticketFor("presence")).token;
      },
      onStateless: ({ payload }) => {
        try {
          const msg = JSON.parse(payload);
          if (msg && typeof msg.t === "string" && msg.by !== this.userId) this.events.onPing(msg);
        } catch {
          /* ignore */
        }
      },
      onAwarenessChange: () => this.emitPresence(),
    });
    this.presence.attach();
    // React to the browser losing or regaining its connection straight away,
    // instead of waiting for the socket to time out.
    window.addEventListener("offline", this.onOffline);
    window.addEventListener("online", this.onOnline);
  }

  private onOffline = () => {
    this.events.onConnection("offline");
    this.socket?.disconnect();
  };

  private onOnline = () => {
    if (!this.destroyed) void this.socket?.connect();
  };

  private emitPresence() {
    const aw = this.presence?.awareness;
    if (!aw) return;
    const peers: PeerState[] = [];
    aw.getStates().forEach((s, clientId) => {
      const u = s.user;
      if (!u || typeof u.id !== "string") return;
      peers.push({
        clientId,
        userId: u.id,
        name: String(u.name ?? "Someone"),
        color: Number(u.color ?? 0) % 8,
        role: u.role,
        fileId: typeof s.file === "string" ? s.file : null,
        mode: typeof s.mode === "string" ? s.mode : null,
      });
    });
    this.events.onPresence(peers);
  }

  /** Tells everyone which file you're in (and whether you're suggesting). */
  setWhere(fileId: string | null, mode: "edit" | "suggest" | "view") {
    this.presence?.setAwarenessField("file", fileId);
    this.presence?.setAwarenessField("mode", mode);
  }

  /** "Something changed, reload it" for notes, files or people. */
  ping(msg: { t: "notes"; f: string } | { t: "files" } | { t: "people" }) {
    this.presence?.sendStateless(JSON.stringify(msg));
  }

  get(fileId: string) {
    return this.docs.get(fileId) ?? null;
  }

  /**
   * Opens a file's shared document: first the copy kept in this browser,
   * then the server's. Resolves once the text is ready (synced, or the local
   * copy when offline). Rejects if neither is available in time.
   */
  open(fileId: string, timeoutMs = 10_000): Promise<LiveDoc> {
    const existing = this.docs.get(fileId);
    if (existing) return Promise.resolve(existing);
    const pending = this.opening.get(fileId);
    if (pending) return pending;
    const p = this.doOpen(fileId, timeoutMs).finally(() => this.opening.delete(fileId));
    this.opening.set(fileId, p);
    return p;
  }

  private async doOpen(fileId: string, timeoutMs: number): Promise<LiveDoc> {
    if (!this.socket || this.destroyed) throw new Error("Live editing is not connected.");
    const first = await this.ticketFor(fileId);
    if (!first.gen) throw new Error("No live document for that file.");
    const gen = first.gen;
    const doc = new Y.Doc();
    const local = new IndexeddbPersistence(`${LOCAL_PREFIX}${this.userId}:${fileId}:${gen}`, doc);
    await Promise.race([local.whenSynced, new Promise((r) => setTimeout(r, 1500))]);
    const hadLocal = doc.getText("content").length > 0;

    let firstToken: string | null = first.token;
    const provider = new HocuspocusProvider({
      websocketProvider: this.socket,
      name: `${this.projectId}/${fileId}`,
      document: doc,
      token: async () => {
        if (firstToken) {
          const t = firstToken;
          firstToken = null;
          return t;
        }
        const t = await this.ticketFor(fileId);
        if (t.gen !== gen) {
          // The shared document was rebuilt: this copy must not be merged into it.
          queueMicrotask(() => this.events.onClosed(fileId, "reload"));
          throw new Error("stale");
        }
        return t.token;
      },
      onUnsyncedChanges: ({ number }) => this.events.onUnsynced(fileId, number > 0),
      onStateless: ({ payload }) => {
        try {
          const msg = JSON.parse(payload);
          if (msg?.t === "flushed" && typeof msg.id === "number") {
            this.flushWaiters.get(msg.id)?.(Boolean(msg.ok));
            this.flushWaiters.delete(msg.id);
          } else if (msg?.t === "closed") {
            this.events.onClosed(fileId, String(msg.reason ?? "closed"));
          } else if (msg?.t === "too_large") {
            this.events.onClosed(fileId, "too_large");
          }
        } catch {
          /* ignore */
        }
      },
    });
    provider.attach();
    // Awareness for cursors lives on the file's own document.
    provider.setAwarenessField("cursor", null);

    const text = doc.getText("content");
    const synced = new Promise<boolean>((resolve) => {
      if (provider.isSynced) return resolve(true);
      provider.on("synced", () => resolve(true));
    });
    const ok = await Promise.race([synced, new Promise<boolean>((r) => setTimeout(() => r(false), timeoutMs))]);
    if (!ok && !hadLocal) {
      provider.destroy();
      local.destroy();
      doc.destroy();
      throw new Error("Couldn't reach live editing.");
    }
    const live: LiveDoc = { fileId, gen, role: first.role, doc, text, provider, undo: new Y.UndoManager(text), local };
    this.docs.set(fileId, live);
    return live;
  }

  /** Asks the server to save a file now; resolves true once it is in the database. */
  flush(fileId: string, timeoutMs = 15_000): Promise<boolean> {
    const live = this.docs.get(fileId);
    if (!live) return Promise.resolve(true);
    if (live.role !== "owner" && live.role !== "editor") return Promise.resolve(true);
    return new Promise((resolve) => {
      const waitUploaded = async () => {
        const start = Date.now();
        while (live.provider.hasUnsyncedChanges && Date.now() - start < timeoutMs) await new Promise((r) => setTimeout(r, 50));
        if (live.provider.hasUnsyncedChanges) return resolve(false);
        const id = this.flushSeq++;
        const timer = setTimeout(() => {
          this.flushWaiters.delete(id);
          resolve(false);
        }, timeoutMs);
        this.flushWaiters.set(id, (ok) => {
          clearTimeout(timer);
          resolve(ok);
        });
        live.provider.sendStateless(JSON.stringify({ t: "flush", id }));
      };
      void waitUploaded();
    });
  }

  hasPending() {
    for (const d of this.docs.values()) if (d.provider.hasUnsyncedChanges) return true;
    return false;
  }

  /** Forgets a file's document (and, with wipe, its offline copy). */
  async close(fileId: string, wipe = false) {
    const live = this.docs.get(fileId);
    if (!live) return;
    this.docs.delete(fileId);
    live.provider.destroy();
    live.undo.destroy();
    if (wipe) await live.local.clearData();
    else await live.local.destroy();
    live.doc.destroy();
  }

  destroy() {
    this.destroyed = true;
    if (typeof window !== "undefined") {
      window.removeEventListener("offline", this.onOffline);
      window.removeEventListener("online", this.onOnline);
    }
    for (const id of [...this.docs.keys()]) void this.close(id);
    this.presence?.destroy();
    this.socket?.destroy();
  }
}

// --- Anchors: positions that follow the text as people edit -----------------------

function b64(bytes: Uint8Array) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
function unb64(s: string) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** A range as two Yjs relative positions; without a live document, plain offsets. */
export function makeAnchor(text: Y.Text | null, from: number, to: number) {
  if (!text) return { from: `abs:${from}`, to: `abs:${to}` };
  return {
    from: b64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, from, 0))),
    to: b64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, to, -1))),
  };
}

/** Where an anchor's range is now, or null if its text is gone. */
export function resolveAnchor(text: Y.Text | null, anchor: { from: string; to: string }, docLength: number) {
  const one = (a: string) => {
    if (a.startsWith("abs:")) {
      const n = Number(a.slice(4));
      return Number.isInteger(n) && n >= 0 && n <= docLength ? n : null;
    }
    if (!text?.doc) return null;
    try {
      const pos = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(unb64(a)), text.doc);
      return pos && pos.type === text ? pos.index : null;
    } catch {
      return null;
    }
  };
  const from = one(anchor.from);
  const to = one(anchor.to);
  if (from === null || to === null) return null;
  return { from: Math.min(from, to), to: Math.max(from, to) };
}
