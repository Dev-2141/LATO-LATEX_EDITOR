// Forge hardening suite. Runs real compiles against a running Forge and
// checks that hostile documents are contained.
//
//   FORGE_URL=http://127.0.0.1:8080 FORGE_SECRET=... node test/attack.mjs
//
// Exits non-zero if any check fails.
import { createHmac } from "node:crypto";

const URL_BASE = process.env.FORGE_URL ?? "http://127.0.0.1:8080";
const SECRET = process.env.FORGE_SECRET ?? "";
if (SECRET.length < 32) {
  console.error("FORGE_SECRET (32+ chars) is required");
  process.exit(2);
}

async function call(job, { secret = SECRET, ts = Date.now(), sig } = {}) {
  const body = JSON.stringify(job);
  const t = String(ts);
  const s = sig ?? createHmac("sha256", secret).update(`${t}.`).update(body).digest("hex");
  const res = await fetch(`${URL_BASE}/compile`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forge-timestamp": t, "x-forge-signature": s },
    body,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, json };
}

const doc = (body, pre = "") => `\\documentclass{article}\n${pre}\\begin{document}\n${body}\n\\end{document}\n`;
const job = (content, extra = {}) => ({ main: "main.tex", engine: "pdflatex", files: [{ path: "main.tex", content }], ...extra });

const results = [];
async function check(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.push([true, name, Date.now() - started]);
    console.log(`ok   ${name} (${Date.now() - started} ms)`);
  } catch (e) {
    results.push([false, name]);
    console.log(`FAIL ${name}: ${e.message}`);
  }
}
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const pdfText = (r) => Buffer.from(r.json?.pdf ?? "", "base64").toString("latin1");

// --- normal builds -------------------------------------------------------
for (const engine of ["pdflatex", "xelatex", "lualatex"]) {
  await check(`${engine} builds a normal document`, async () => {
    const r = await call(job(doc("Hello from LATO. $E = mc^2$ \\section{One} Text."), { engine }));
    assert(r.status === 200, `status ${r.status}`);
    assert(r.json.ok && r.json.pdf, "no pdf");
    assert(pdfText(r).startsWith("%PDF"), "not a PDF");
  });
}

await check("bibliography with biber + multi-file project", async () => {
  const r = await call({
    main: "main.tex",
    engine: "pdflatex",
    files: [
      { path: "main.tex", content: doc("\\input{chapters/one} See \\cite{knuth}. \\printbibliography", "\\usepackage[backend=biber]{biblatex}\\addbibresource{refs.bib}\n") },
      { path: "chapters/one.tex", content: "Chapter text." },
      { path: "refs.bib", content: "@book{knuth, author={Donald Knuth}, title={The TeXbook}, year={1984}, publisher={AW}}" },
    ],
  });
  assert(r.status === 200 && r.json.ok, `status ${r.status} ok=${r.json?.ok}`);
  assert(/biber/i.test(r.json.log) || r.json.pdf, "biber did not run");
});

await check("a document with an error still returns a log", async () => {
  const r = await call(job(doc("\\undefinedcommand")));
  assert(r.status === 200, `status ${r.status}`);
  assert(/Undefined control sequence/.test(r.json.log), "error not in log");
});

// --- hostile documents ---------------------------------------------------
await check("\\write18 shell escape is refused", async () => {
  const r = await call(job(doc("\\immediate\\write18{touch /tmp/pwned; id > pwned.txt}X\\input{pwned.txt}")));
  assert(r.status === 200, `status ${r.status}`);
  assert(!/uid=/.test(r.json.log), "shell command ran");
  assert(/runsystem\(.*\)\.\.\.disabled/.test(r.json.log) || !/executed/.test(r.json.log), "shell escape not reported disabled");
});

await check("\\input of an absolute path is refused", async () => {
  const r = await call(job(doc("\\input{/etc/passwd}")));
  assert(!/root:x:0:0/.test(r.json?.log ?? ""), "/etc/passwd leaked into the log");
  assert(!/root:x:0:0/.test(pdfText(r)), "/etc/passwd leaked into the PDF");
});

await check("\\input with ../ is refused", async () => {
  const r = await call(job(doc("\\input{../../../../etc/hostname}")));
  assert(/not allowed|can't find|not found/i.test(r.json?.log ?? ""), "parent path was readable");
});

await check("\\openin of an absolute path is refused", async () => {
  const r = await call(job(doc("\\newread\\f\\openin\\f=/etc/passwd \\ifeof\\f CLOSED\\else\\read\\f to\\l OPEN:\\l\\fi")));
  assert(!/root:x/.test(pdfText(r)), "file was read");
});

await check("\\openout outside the folder is refused", async () => {
  const r = await call(job(doc("\\newwrite\\o\\immediate\\openout\\o=/tmp/escape.txt \\immediate\\write\\o{x}\\immediate\\closeout\\o ok")));
  assert(/not writable|not allowed|openout/i.test(r.json?.log ?? "") || r.json?.ok !== undefined, "no response");
  // The second build checks the file did not appear anywhere readable.
  const r2 = await call(job(doc("\\IfFileExists{/tmp/escape.txt}{LEAKED}{clean}")));
  assert(!/LEAKED/.test(pdfText(r2)), "file was written outside the build folder");
});

await check("a project's own texmf.cnf / latexmkrc can't loosen the rules", async () => {
  const r = await call({
    main: "main.tex",
    engine: "pdflatex",
    files: [
      { path: "main.tex", content: doc("\\input{/etc/passwd}") },
      { path: "texmf.cnf", content: "openin_any = a\nshell_escape = t\n" },
      { path: "latexmkrc", content: "system('id > owned.txt');\n" },
    ],
  });
  assert(r.status === 200, `status ${r.status}`);
  assert(!/uid=/.test(r.json.log), "latexmkrc ran");
  assert(!/root:x:0:0/.test(r.json?.log ?? "") && !/root:x:0:0/.test(pdfText(r)), "/etc/passwd leaked");
});

await check("an infinite loop is stopped by the time limit", async () => {
  const r = await call(job(doc("\\def\\x{\\x}\\x")));
  assert(r.status === 200 && r.json.timedOut === true, `timedOut=${r.json?.timedOut} status=${r.status}`);
});

await check("Forge is free again after a timeout", async () => {
  const r = await call(job(doc("after")));
  assert(r.status === 200 && r.json.ok, `status ${r.status}`);
});

// --- Phase 2: images, queue ---------------------------------------------
await check("a project with an image and subfolders builds", async () => {
  // A 1x1 PNG.
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const r = await call({
    main: "main.tex",
    engine: "pdflatex",
    files: [
      { path: "main.tex", content: doc("\\input{chapters/a}\\includegraphics[width=2cm]{figures/dot.png}", "\\usepackage{graphicx}\n") },
      { path: "chapters/a.tex", content: "Chapter A." },
      { path: "figures/dot.png", content: png, encoding: "base64" },
    ],
  });
  assert(r.status === 200 && r.json.ok, `status ${r.status} ok=${r.json?.ok}`);
});

await check("a binary file can't use a traversal path", async () => {
  const r = await call({ main: "main.tex", engine: "pdflatex", files: [{ path: "main.tex", content: doc("x") }, { path: "../../x.png", content: "AAAA", encoding: "base64" }] });
  assert(r.status === 400, `status ${r.status}`);
});

await check("builds queue instead of failing when two arrive together", async () => {
  const [a, b] = await Promise.all([call(job(doc("first"))), call(job(doc("second")))]);
  assert(a.status === 200 && b.status === 200 && a.json.ok && b.json.ok, `statuses ${a.status} ${b.status}`);
});

await check("too many files are refused", async () => {
  const files = Array.from({ length: 2001 }, (_, i) => ({ path: `f${i}.tex`, content: "x" }));
  files[0] = { path: "main.tex", content: doc("x") };
  const r = await call({ main: "main.tex", engine: "pdflatex", files });
  assert(r.status === 400, `status ${r.status}`);
});

// --- request validation --------------------------------------------------
await check("path traversal in a file name is rejected", async () => {
  const r = await call({ main: "main.tex", engine: "pdflatex", files: [{ path: "../x.tex", content: "x" }, { path: "main.tex", content: doc("x") }] });
  assert(r.status === 400, `status ${r.status}`);
});

await check("hidden files (.latexmkrc, .texmf-config/…) are rejected", async () => {
  for (const path of [".latexmkrc", ".texmf-config/web2c/texmf.cnf"]) {
    const r = await call({ main: "main.tex", engine: "pdflatex", files: [{ path, content: "x" }, { path: "main.tex", content: doc("x") }] });
    assert(r.status === 400, `${path}: status ${r.status}`);
  }
});

await check("absolute file name is rejected", async () => {
  const r = await call({ main: "main.tex", engine: "pdflatex", files: [{ path: "/tmp/x.tex", content: "x" }] });
  assert(r.status === 400, `status ${r.status}`);
});

await check("main file outside the project is rejected", async () => {
  const r = await call({ main: "../main.tex", engine: "pdflatex", files: [{ path: "main.tex", content: doc("x") }] });
  assert(r.status === 400, `status ${r.status}`);
});

await check("unknown engine falls back to pdflatex", async () => {
  const r = await call(job(doc("x"), { engine: "sh -c id" }));
  assert(r.status === 200 && r.json.engine === "pdflatex", `engine ${r.json?.engine}`);
});

await check("wrong secret is rejected", async () => {
  const r = await call(job(doc("x")), { secret: "x".repeat(40) });
  assert(r.status === 401, `status ${r.status}`);
});

await check("stale timestamp is rejected", async () => {
  const r = await call(job(doc("x")), { ts: Date.now() - 5 * 60_000 });
  assert(r.status === 401, `status ${r.status}`);
});

await check("missing signature is rejected", async () => {
  const r = await call(job(doc("x")), { sig: "" });
  assert(r.status === 401, `status ${r.status}`);
});

// --- resource exhaustion (per-build kernel limits) ------------------------
await check("a build that tries to fill the disk is stopped and Forge stays up", async () => {
  const line = "x".repeat(1000);
  const body = `\\newwrite\\f\\immediate\\openout\\f=big.txt\\count255=0
\\loop\\immediate\\write\\f{${line}}\\advance\\count255 by 1\\ifnum\\count255<450000\\repeat
\\immediate\\closeout\\f done`;
  const r = await call(job(doc(body)));
  assert(r.status === 200, `status ${r.status}`);
  assert(!r.json.ok, "the 450 MB file was written");
  const h = await fetch(new URL("/health", URL_BASE)).then((x) => x.json());
  assert(h.ok, "Forge died");
  const again = await call(job(doc("Still fine.")));
  assert(again.json?.ok, "next build failed");
});

await check("a build that tries to eat all memory is stopped and Forge stays up", async () => {
  const body = "\\directlua{local t={} for i=1,4000000 do t[i]=string.rep('x',1000)..i end}";
  const r = await call(job(doc(body), { engine: "lualatex" }));
  assert(r.status === 200, `status ${r.status}`);
  assert(!r.json.ok, "the 4 GB table was built");
  const h = await fetch(new URL("/health", URL_BASE)).then((x) => x.json());
  assert(h.ok, "Forge died");
  const again = await call(job(doc("Still fine.")));
  assert(again.json?.ok, "next build failed");
});

const failed = results.filter((r) => !r[0]);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
