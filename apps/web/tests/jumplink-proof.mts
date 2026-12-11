// Run with Forge up: FORGE_SECRET=… node --experimental-strip-types tests/jumplink-proof.mts [pdflatex|xelatex|lualatex]
// Needs pdftotext (poppler-utils).
// Jump-link proof: builds a realistic multi-file document with Forge, then
// checks every word in the PDF (positions from pdftotext) against the source
// line it came from, in both directions.
import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { forwardSearch, parseSynctex, reverseSearch } from "../lib/tex/synctex.ts";

const words = ["amber","basalt","cobalt","delta","ember","fjord","garnet","harbor","indigo","jasper","kelp","lumen","mica","nectar","onyx","prism","quartz","river","sable","tundra"];
let seq = 0;
const tok = () => { seq++; return `${words[seq % 20]}${String.fromCharCode(97 + (seq % 26))}${seq}`; };

const files: Record<string, string> = {};
const lines: Record<string, string[]> = {};
function chapter(name: string, title: string) {
  const L: string[] = [`\\chapter{${title} ${tok()}}`, ""];
  for (let p = 0; p < 14; p++) {
    L.push(`${tok()} ${tok()} words of plain text ${tok()} continue here ${tok()} and more.`);
    L.push(`A second source line ${tok()} in the same paragraph ${tok()} with $a^2+b^2=c^2$ inline ${tok()}.`);
    if (p % 4 === 1) { L.push("\\begin{itemize}"); L.push(`  \\item ${tok()} item one ${tok()}`); L.push(`  \\item ${tok()} item two\\footnote{Footnote ${tok()} text ${tok()}.}`); L.push("\\end{itemize}"); }
    if (p % 4 === 2) { L.push("\\begin{equation}"); L.push("  E = mc^2 \\label{eq:" + seq + "}"); L.push("\\end{equation}"); }
    if (p % 4 === 3) { L.push("\\begin{table}[h]\\centering"); L.push(`\\begin{tabular}{ll} ${tok()} & ${tok()} \\\\ ${tok()} & ${tok()} \\end{tabular}`); L.push(`\\caption{Table ${tok()} caption ${tok()}}`); L.push("\\end{table}"); }
    L.push("");
  }
  lines[name] = L; files[name] = L.join("\n") + "\n";
}
chapter("chapters/one.tex", "Background");
chapter("chapters/two.tex", "Method");
chapter("chapters/three.tex", "Results");
const main = ["\\documentclass[11pt]{report}", "\\usepackage[T1]{fontenc}", "\\usepackage{amsmath}", "\\begin{document}", `\\title{Proof ${tok()}}`, "\\maketitle", "\\tableofcontents", `Opening ${tok()} paragraph ${tok()} in main.`, "", "\\input{chapters/one}", "\\include{chapters/two}", "\\input{chapters/three.tex}", "\\end{document}"];
lines["main.tex"] = main; files["main.tex"] = main.join("\n") + "\n";

const body = JSON.stringify({ main: "main.tex", engine: process.argv[2] ?? "pdflatex", files: Object.entries(files).map(([path, content]) => ({ path, content })) });
const ts = Date.now().toString();
const sig = createHmac("sha256", (process.env.FORGE_SECRET ?? "")).update(`${ts}.`).update(body).digest("hex");
const res = await fetch(new URL("/compile", process.env.FORGE_URL ?? "http://127.0.0.1:8080"), { method: "POST", headers: { "content-type": "application/json", "x-forge-timestamp": ts, "x-forge-signature": sig }, body });
const out = await res.json() as { ok: boolean; pdf: string; synctex: string; ms: number };
if (!out.pdf || !out.synctex) throw new Error("no pdf/synctex " + JSON.stringify(out).slice(0, 300));
writeFileSync("/tmp/lato-jumplink-proof.pdf", Buffer.from(out.pdf, "base64")); writeFileSync("/tmp/lato-jumplink-out.json", JSON.stringify(out));
const index = parseSynctex(gunzipSync(Buffer.from(out.synctex, "base64")).toString("utf8"), Object.keys(files));

// Where each token lives in the source.
const where = new Map<string, { file: string; line: number }>();
for (const [file, L] of Object.entries(lines)) L.forEach((t, i) => { for (const m of t.matchAll(/[a-z]+[a-z]\d+/g)) where.set(m[0], { file, line: i + 1 }); });

// Every token in the PDF with its position.
const xml = execFileSync("pdftotext", ["-bbox", "/tmp/lato-jumplink-proof.pdf", "-"]).toString();
let page = 0; let rev = 0, revOk = 0, fwd = 0, fwdOk = 0; const misses: string[] = [];
const occ = new Map<string, { page: number; cx: number; cy: number; w: string }[]>();
for (const line of xml.split("\n")) {
  if (line.includes("<page ")) { page++; continue; }
  const m = /xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]+)</.exec(line);
  if (!m) continue;
  const w = m[5].replace(/[.,]$/, "");
  const src = where.get(w);
  if (!src) continue;
  const [x0, y0, x1, y1] = [m[1], m[2], m[3], m[4]].map(Number);
  // Reverse: click the middle of the word.
  rev++;
  const hit = reverseSearch(index, page, (x0 + x1) / 2, (y0 + y1) / 2);
  // Words in the title page and contents come from \maketitle / \tableofcontents.
  const generated = hit?.file === "main.tex" && (hit.line === 6 || hit.line === 7) && page <= 2;
  if (hit && ((hit.file === src.file && hit.line === src.line) || generated)) revOk++;
  else if (misses.length < 12) misses.push(`reverse ${w} p${page} -> ${hit?.file}:${hit?.line} want ${src.file}:${src.line}`);
  // Forward: the first time we meet a source line, its spot must cover this word.
  const key = `${src.file}:${src.line}`;
  const list = occ.get(key) ?? []; list.push({ page, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w }); occ.set(key, list);
}
for (const [key, list] of occ) {
  fwd++;
  const [file, ln] = [key.slice(0, key.lastIndexOf(":")), Number(key.slice(key.lastIndexOf(":") + 1))];
  const spot = forwardSearch(index, file, ln);
  if (spot && list.some((o) => o.page === spot.page && spot.rects.some((r) => o.cx >= r.x - 1 && o.cx <= r.x + r.w + 1 && o.cy >= r.y - 1 && o.cy <= r.y + r.h + 1))) fwdOk++;
  else if (misses.length < 24) misses.push(`forward ${key} (${list[0].w} p${list.map((o) => o.page)}) -> p${spot?.page} ${JSON.stringify(spot?.rects.slice(0, 2))}`);
}
console.log(`engine ${process.argv[2] ?? "pdflatex"}: ${page} pages, built in ${out.ms} ms, synctex ${Math.round(out.synctex.length * 0.75 / 1024)} KB gz`);
console.log(`reverse (click word -> source line): ${revOk}/${rev} = ${(100 * revOk / rev).toFixed(1)}%`);
console.log(`forward (source line -> PDF spot):   ${fwdOk}/${fwd} = ${(100 * fwdOk / fwd).toFixed(1)}%`);
for (const x of misses) console.log("  ", x);
