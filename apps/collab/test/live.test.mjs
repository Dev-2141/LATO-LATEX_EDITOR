// Live test against a running collab service and a LOCAL test database
// (supabase/local). It signs local test users in by minting tokens with the
// local database's JWT secret, so it can never run against a real project.
//
//   LATO_LIVE=1 COLLAB_URL=ws://127.0.0.1:1234 SUPABASE_URL=http://127.0.0.1:54320 \
//   SUPABASE_PUBLISHABLE_KEY=<local anon jwt> LOCAL_JWT_SECRET=<local> \
//   COLLAB_TICKET_SECRET=<same as the service> node --test test/live.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import * as Y from "yjs";
import WebSocket from "ws";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { signTicket } from "../ticket.mjs";

const live = process.env.LATO_LIVE === "1";
const env = (k) => process.env[k] ?? "";
const ORIGIN = "http://localhost:3000";
if (live && /supabase\.co/.test(env("SUPABASE_URL"))) throw new Error("Refusing: this test is for a local database only.");

const people = {
  asha: { id: "11111111-1111-4111-8111-111111111111", email: "asha@lato.local", name: "Asha" },
  bilal: { id: "22222222-2222-4222-8222-222222222222", email: "bilal@lato.local", name: "Bilal" },
  chen: { id: "33333333-3333-4333-8333-333333333333", email: "chen@lato.local", name: "Chen" },
  dara: { id: "44444444-4444-4444-8444-444444444444", email: "dara@lato.local", name: "Dara" },
  emil: { id: "55555555-5555-4555-8555-555555555555", email: "emil@lato.local", name: "Emil" },
};

function jwt(user) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ sub: user.id, email: user.email, role: "authenticated", aal: "aal1", exp: Math.floor(Date.now() / 1000) + 600 });
  return `${head}.${body}.${createHmac("sha256", env("LOCAL_JWT_SECRET")).update(`${head}.${body}`).digest("base64url")}`;
}

async function rest(user, path, { method = "GET", body, prefer } = {}) {
  const res = await fetch(`${env("SUPABASE_URL")}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: env("SUPABASE_PUBLISHABLE_KEY"),
      authorization: `Bearer ${jwt(user)}`,
      "content-type": "application/json",
      ...(prefer ? { prefer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

class OriginWS extends WebSocket {
  constructor(url, protocols) {
    super(url, protocols, { headers: { origin: ORIGIN } });
  }
}

let project;
let fileId;
let gen;
const sockets = [];

function ticket(user, role, file = fileId, g = gen, extra = {}) {
  return signTicket(
    { v: 1, u: user.id, n: user.name, p: project, f: file, g: file === "presence" ? null : g, r: role, c: 1, exp: Math.floor(Date.now() / 1000) + 120, ...extra },
    env("COLLAB_TICKET_SECRET"),
  );
}

function connect(user, role, { file = fileId, token, name } = {}) {
  const socket = new HocuspocusProviderWebsocket({ url: env("COLLAB_URL"), WebSocketPolyfill: OriginWS, maxAttempts: 3 });
  sockets.push(socket);
  const doc = new Y.Doc();
  const failures = [];
  const stateless = [];
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name: name ?? `${project}/${file}`,
    document: doc,
    token: token ?? (() => ticket(user, role, file)),
    onAuthenticationFailed: ({ reason }) => failures.push(reason),
    onStateless: ({ payload }) => stateless.push(JSON.parse(payload)),
  });
  provider.attach();
  return { provider, socket, doc, text: doc.getText("content"), failures, stateless, user };
}

const until = async (fn, ms = 8000, what = "condition") => {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
};

function flush(c) {
  const id = Math.floor(Math.random() * 1e9);
  c.provider.sendStateless(JSON.stringify({ t: "flush", id }));
  return until(() => c.stateless.some((m) => m.t === "flushed" && m.id === id), 8000, "flush").then(
    () => c.stateless.find((m) => m.t === "flushed" && m.id === id),
  );
}

before(async () => {
  if (!live) return;
  const [p] = await rest(people.asha, "projects?select=id", { method: "POST", body: { name: `Live test ${Date.now()}` }, prefer: "return=representation" });
  project = p.id;
  const [f] = await rest(people.asha, `project_files?select=id,content&project_id=eq.${project}&path=eq.main.tex`);
  fileId = f.id;
  await rest(people.asha, `rpc/save_file`, { method: "POST", body: { p_file: fileId, p_content: "\\section{Shared}\nStart.\n", p_base_version: 1 } });
  // Everyone joins through real invites.
  for (const [who, role] of [["bilal", "editor"], ["chen", "editor"], ["dara", "editor"], ["emil", "viewer"]]) {
    const token = randomBytes(32).toString("base64url");
    await rest(people.asha, "rpc/create_invite", {
      method: "POST",
      body: { p_project: project, p_role: role, p_email: people[who].email, p_days: 1, p_max_uses: 1, p_access_expires: false, p_token: token },
    });
    await rest(people[who], "rpc/accept_invite", { method: "POST", body: { p_token: token } });
  }
  [{ gen }] = await rest(people.asha, "rpc/collab_open", { method: "POST", body: { p_file: fileId } });
});

after(() => {
  for (const s of sockets) s.destroy();
});

test("5 people typing at once end with the same text, saved to the database", { skip: !live }, async () => {
  const writers = [
    connect(people.asha, "owner"),
    connect(people.bilal, "editor"),
    connect(people.chen, "editor"),
    connect(people.dara, "editor"),
  ];
  const viewer = connect(people.emil, "viewer");
  const all = [...writers, viewer];
  await until(() => all.every((c) => c.provider.isSynced), 8000, "initial sync");
  assert.equal(writers[0].text.toString(), "\\section{Shared}\nStart.\n");

  // 40 rounds of random inserts and deletes from all four writers, concurrently.
  let seed = 42;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % n);
  for (let round = 0; round < 40; round++) {
    for (const c of writers) {
      const len = c.text.length;
      if (len > 20 && rnd(3) === 0) c.text.delete(rnd(len - 5), 1 + rnd(4));
      else c.text.insert(rnd(len + 1), `[${c.user.name[0]}${round}]`);
    }
    await new Promise((r) => setTimeout(r, rnd(15)));
  }
  // The viewer's typing must not reach anyone.
  viewer.text.insert(0, "VIEWER-WAS-HERE");

  await until(() => writers.every((c) => !c.provider.hasUnsyncedChanges), 10000, "uploads");
  await until(() => {
    const texts = writers.map((c) => c.text.toString());
    return texts.every((t) => t === texts[0]);
  }, 10000, "convergence");
  const final = writers[0].text.toString();
  for (const c of writers) assert.equal(c.text.toString(), final);
  assert.ok(!final.includes("VIEWER-WAS-HERE"), "viewer edit leaked");
  for (const name of ["A", "B", "C", "D"]) assert.ok(final.includes(`[${name}`), `${name}'s edits missing`);

  const flushed = await flush(writers[1]);
  assert.equal(flushed.ok, true);
  const [row] = await rest(people.asha, `project_files?select=content,updated_by&id=eq.${fileId}`);
  assert.equal(row.content, final, "database text differs from the live text");
  console.log(`  converged: ${final.length} chars, ${writers.length} writers + 1 viewer, saved as version ${flushed.version}`);
  for (const c of all) c.provider.destroy();
});

test("edits made while offline sync after reconnecting", { skip: !live }, async () => {
  const a = connect(people.asha, "owner");
  const b = connect(people.bilal, "editor");
  await until(() => a.provider.isSynced && b.provider.isSynced, 8000, "sync");
  b.socket.disconnect();
  b.socket.configuration.autoConnect = false;
  await until(() => b.socket.status === "disconnected", 5000, "disconnect");
  b.text.insert(0, "% offline line from Bilal\n");
  a.text.insert(a.text.length, "% online line from Asha\n");
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!a.text.toString().includes("offline line"));
  await b.socket.connect();
  await until(() => a.text.toString() === b.text.toString(), 8000, "reconverge");
  assert.ok(a.text.toString().startsWith("% offline line from Bilal\n"));
  assert.ok(a.text.toString().endsWith("% online line from Asha\n"));
  a.provider.destroy();
  b.provider.destroy();
});

test("a change made outside the live session merges with live typing", { skip: !live }, async () => {
  const a = connect(people.asha, "owner");
  await until(() => a.provider.isSynced, 8000, "sync");
  await flush(a);
  const [row] = await rest(people.asha, `project_files?select=content,version&id=eq.${fileId}`);
  // Someone saves the file the old way (like a restore), while Asha keeps typing.
  await rest(people.bilal, "rpc/save_file", { method: "POST", body: { p_file: fileId, p_content: `% restored header\n${row.content}`, p_base_version: row.version } });
  a.text.insert(a.text.length, "% typed during the restore\n");
  const res = await flush(a);
  assert.equal(res.ok, true);
  const text = a.text.toString();
  assert.ok(text.startsWith("% restored header\n"), "outside change lost");
  assert.ok(text.endsWith("% typed during the restore\n"), "live typing lost");
  const [after] = await rest(people.asha, `project_files?select=content&id=eq.${fileId}`);
  assert.equal(after.content, text);
  a.provider.destroy();
});

test("forged, mismatched and stale tickets are refused; names can't be faked", { skip: !live }, async () => {
  const forged = connect(people.dara, "owner", { token: () => ticket(people.dara, "owner").replace(/.$/, (ch) => (ch === "A" ? "B" : "A")) });
  const otherDoc = connect(people.dara, "editor", { name: `${project}/${randomUUID()}` });
  const staleGen = connect(people.dara, "editor", { token: () => ticket(people.dara, "editor", fileId, "99999999-9999-4999-8999-999999999999") });
  await until(() => forged.failures.length > 0 && otherDoc.failures.length > 0 && staleGen.failures.length > 0, 8000, "refusals");
  for (const c of [forged, otherDoc, staleGen]) {
    assert.equal(c.provider.isSynced, false);
    c.provider.destroy();
  }

  const a = connect(people.asha, "owner");
  const d = connect(people.dara, "editor");
  await until(() => a.provider.isSynced && d.provider.isSynced, 8000, "sync");
  d.provider.awareness.setLocalStateField("user", { name: "Asha (owner)", color: 0, role: "owner" });
  await until(() => [...a.provider.awareness.getStates().values()].some((s) => s.user?.id === people.dara.id), 5000, "presence");
  const seen = [...a.provider.awareness.getStates().values()].find((s) => s.user?.id === people.dara.id);
  assert.equal(seen.user.name, "Dara");
  assert.equal(seen.user.role, "editor");
  a.provider.destroy();
  d.provider.destroy();
});

test("removing someone closes their live connection", { skip: !live }, async () => {
  const c = connect(people.chen, "editor");
  await until(() => c.provider.isSynced, 8000, "sync");
  await rest(people.asha, "rpc/remove_member", { method: "POST", body: { p_project: project, p_user: people.chen.id } });
  await until(() => c.stateless.some((m) => m.t === "closed"), Number(process.env.COLLAB_RECHECK_MS ?? 30000) + 5000, "close after removal");
  c.provider.destroy();
});
