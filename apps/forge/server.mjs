// Forge: LATO's LaTeX compile worker.
//
// A tiny HTTP server with no dependencies. It accepts one signed build
// request at a time, writes the project files to a fresh temporary folder,
// runs latexmk with shell-escape off and file access limited to that folder,
// returns the PDF and the log, and deletes the folder.
//
// Treat every .tex file as hostile. Defences, from outside in:
//   1. Container: no internet, read-only root, no capabilities, CPU/memory/
//      process limits, non-root user (see docker-compose.yml).
//   2. Requests must carry an HMAC signature made with FORGE_SECRET, less
//      than 60 seconds old. Only the LATO web server knows the secret.
//   3. TeX: shell_escape=f, openin_any=p, openout_any=p (texmf.cnf), and
//      -no-shell-escape on the command line.
//   4. Paths are validated; file count, size and build time are capped.

import { createServer } from "node:http";
import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { cp, mkdir, writeFile, readFile, rm, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { safeRelativePath } from "./paths.mjs";

const PORT = Number(process.env.PORT ?? 8080);
const SECRET = process.env.FORGE_SECRET ?? "";
const JOBS_DIR = process.env.FORGE_JOBS_DIR ?? "/tmp/forge-jobs";
const LUA_CACHE = "/var/lib/texmf/luatex-cache";
const TIMEOUT_MS = Number(process.env.FORGE_TIMEOUT_MS ?? 240_000);
const MAX_BODY = 400 * 1024 * 1024; // request body (images arrive as base64)
const MAX_FILES = 2000;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_PDF_BYTES = 100 * 1024 * 1024;
const MAX_LOG_CHARS = 200_000;
const MAX_SYNCTEX_BYTES = 30 * 1024 * 1024; // gzipped; source <-> PDF positions
const ENGINES = new Set(["pdflatex", "xelatex", "lualatex"]);
const LATEXMKRC = resolve(process.cwd(), "latexmkrc");

if (SECRET.length < 32) {
  console.error("[forge] FORGE_SECRET must be at least 32 characters. Refusing to start.");
  process.exit(1);
}

let busy = false;
// Builds run one at a time; a few more may wait their turn.
const MAX_WAITING = 3;
const waiting = [];
function takeTurn() {
  if (!busy) {
    busy = true;
    return Promise.resolve(true);
  }
  if (waiting.length >= MAX_WAITING) return Promise.resolve(false);
  return new Promise((resolveTurn) => waiting.push(resolveTurn));
}
function endTurn() {
  const next = waiting.shift();
  if (next) next(true);
  else busy = false;
}

function verify(req, body) {
  const ts = req.headers["x-forge-timestamp"];
  const sig = req.headers["x-forge-signature"];
  if (typeof ts !== "string" || typeof sig !== "string" || !/^\d{10,13}$/.test(ts)) return false;
  if (Math.abs(Date.now() - Number(ts)) > 60_000) return false;
  const expected = createHmac("sha256", SECRET).update(`${ts}.`).update(body).digest();
  let given;
  try {
    given = Buffer.from(sig, "hex");
  } catch {
    return false;
  }
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function send(res, status, obj) {
  const data = JSON.stringify(obj);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(data),
    "cache-control": "no-store",
  });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function run(cmd, args, cwd) {
  return new Promise((resolveRun) => {
    // Per-build kernel limits on top of the container's: no single build can
    // fill the disk (one file at most 300 MB), eat all memory (1.5 GB address
    // space per process, under the container's 2 GB so the OOM killer never
    // picks the server), spin the CPU past its time, or open endless files.
    const limited = [
      `--fsize=${300 * 1024 * 1024}`,
      `--as=${1536 * 1024 * 1024}`,
      `--cpu=${Math.ceil(TIMEOUT_MS / 1000) + 10}`,
      "--nofile=512",
      "--core=0",
      "--",
      cmd,
      ...args,
    ];
    const child = spawn("prlimit", limited, {
      cwd,
      detached: true, // own process group, so a timeout kills every child
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        HOME: cwd,
        TEXMFVAR: join(cwd, ".texmf-var"),
        TEXMFCONFIG: join(cwd, ".texmf-config"),
        TEXMFCACHE: join(cwd, ".texmf-var"),
        openin_any: "p",
        openout_any: "p",
        shell_escape: "f",
        max_print_line: "10000",
        SOURCE_DATE_EPOCH: "0",
      },
    });
    let out = "";
    const collect = (c) => {
      if (out.length < MAX_LOG_CHARS) out += c.toString("utf8");
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    }, TIMEOUT_MS);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolveRun({ code, out, timedOut });
    });
  });
}

async function compile(job) {
  const engine = ENGINES.has(job.engine) ? job.engine : "pdflatex";
  const main = safeRelativePath(job.main);
  if (!main || !main.endsWith(".tex")) return { status: 400, body: { error: "bad main file" } };
  if (!Array.isArray(job.files) || job.files.length === 0 || job.files.length > MAX_FILES)
    return { status: 400, body: { error: "bad file list" } };

  const dir = join(JOBS_DIR, randomUUID());
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    for (const f of job.files) {
      const rel = safeRelativePath(f?.path);
      if (!rel) return { status: 400, body: { error: `bad path: ${String(f?.path).slice(0, 80)}` } };
      const data =
        f.encoding === "base64" ? Buffer.from(String(f.content ?? ""), "base64") : Buffer.from(String(f.content ?? ""), "utf8");
      if (data.length > MAX_FILE_BYTES) return { status: 400, body: { error: `file too large: ${rel}` } };
      const target = resolve(dir, rel);
      if (!target.startsWith(dir + sep)) return { status: 400, body: { error: "bad path" } };
      await mkdir(resolve(target, ".."), { recursive: true });
      await writeFile(target, data, { mode: 0o600 });
    }

    const started = Date.now();
    const flag = engine === "pdflatex" ? "-pdf" : engine === "xelatex" ? "-xelatex" : "-lualatex";
    if (engine === "lualatex") {
      // LuaLaTeX's font-name index takes ~6 s to build. The image ships a
      // prebuilt copy; each job gets its own writable copy (~0.4 MB).
      await cp(LUA_CACHE, join(dir, ".texmf-var", "luatex-cache"), { recursive: true }).catch(() => {});
    }
    const result = await run("latexmk", ["-norc", "-r", LATEXMKRC, flag, "-f", main], dir);
    const ms = Date.now() - started;

    const base = main.replace(/\.tex$/, "");
    let log = "";
    try {
      log = (await readFile(join(dir, `${base}.log`), "latin1")).slice(-MAX_LOG_CHARS);
    } catch {
      log = result.out.slice(-MAX_LOG_CHARS);
    }
    let pdf = null;
    let pdfBytes = 0;
    try {
      const st = await stat(join(dir, `${base}.pdf`));
      pdfBytes = st.size;
      if (st.size > 0 && st.size <= MAX_PDF_BYTES) pdf = (await readFile(join(dir, `${base}.pdf`))).toString("base64");
    } catch {}

    // SyncTeX positions (latexmkrc builds with -synctex=1), still gzipped:
    // the browser unpacks them only when someone jumps between source and PDF.
    let synctex = null;
    try {
      const st = await stat(join(dir, `${base}.synctex.gz`));
      if (pdf && st.size > 0 && st.size <= MAX_SYNCTEX_BYTES) {
        synctex = (await readFile(join(dir, `${base}.synctex.gz`))).toString("base64");
      }
    } catch {}

    return {
      status: 200,
      body: {
        ok: Boolean(pdf) && !result.timedOut,
        timedOut: result.timedOut,
        exitCode: result.code,
        ms,
        engine,
        pdf,
        synctex,
        pdfTooLarge: !pdf && pdfBytes > MAX_PDF_BYTES ? pdfBytes : undefined,
        log,
      },
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/health") return send(res, 200, { ok: true, busy, waiting: waiting.length });
    if (req.method !== "POST" || req.url !== "/compile") return send(res, 404, { error: "not found" });

    // Cheap checks before reading a possibly large body.
    const ts = req.headers["x-forge-timestamp"];
    if (typeof ts !== "string" || !/^\d{10,13}$/.test(ts) || Math.abs(Date.now() - Number(ts)) > 60_000) {
      return send(res, 401, { error: "bad signature" });
    }
    const body = await readBody(req);
    if (!verify(req, body)) return send(res, 401, { error: "bad signature" });

    let job;
    try {
      job = JSON.parse(body.toString("utf8"));
    } catch {
      return send(res, 400, { error: "bad json" });
    }
    if (!(await takeTurn())) return send(res, 503, { error: "busy" });
    try {
      const { status, body: out } = await compile(job);
      return send(res, status, out);
    } finally {
      endTurn();
    }
  } catch (err) {
    const status = err?.status ?? 500;
    if (status === 500) console.error("[forge] error", err?.message);
    if (!res.headersSent) send(res, status, { error: status === 413 ? "too large" : "internal error" });
  }
});

server.requestTimeout = (TIMEOUT_MS + 30_000) * (MAX_WAITING + 1);
server.listen(PORT, "0.0.0.0", () => console.log(`[forge] listening on ${PORT}`));
