// Run with Forge up: FORGE_SECRET=… node --experimental-strip-types tests/ieee-ref-proof.mts
// Needs pdftotext (poppler-utils).
// Reference builder proof: every kind of reference goes through the real
// IEEEtran.bst build, and the printed reference list is compared word for word
// with the builder's preview. The .bbl is printed too, to check italics.
import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { ieeePreview, makeKey, previewText, toBibtex, type RefInput } from "../lib/tex/ieee-ref.ts";

export const samples: RefInput[] = [
  { kind: "article", authors: "Claude E. Shannon", title: "A mathematical theory of communication", journal: "Bell Syst. Tech. J.", volume: "27", number: "3", pages: "379-423", month: "jul", year: "1948", doi: "10.1002/j.1538-7305.1948.tb01338.x" },
  { kind: "article", authors: "Ana Author\nBen Builder", title: "MIMO detection with 5G pilots", journal: "IEEE Trans. Wireless Commun.", volume: "21", pages: "88", year: "2022" },
  { kind: "article", authors: "A One\nB Two\nC Three\nD Four\nE Five\nF Six\nG Seven", title: "Many hands", journal: "IEEE Access", volume: "9", pages: "1-10", month: "sep", year: "2021" },
  { kind: "conference", authors: "Ana Author\nBen Builder\nChen Coder", title: "Fast decoding for short packets", booktitle: "Proc. IEEE Int. Conf. Commun. (ICC)", address: "Rome, Italy", month: "may", year: "2023", pages: "1-6" },
  { kind: "conference", authors: "Jean-Pierre van der Berg", title: "Edge caching & 50% less delay", booktitle: "Proc. IEEE GLOBECOM", year: "2020" },
  { kind: "book", authors: "Leslie Lamport", title: "LaTeX: A document preparation system", edition: "2nd", publisher: "Addison-Wesley", address: "Reading, MA, USA", year: "1994" },
  { kind: "book", authors: "Simon Haykin", title: "Communication Systems", publisher: "Wiley", year: "2001" },
  { kind: "chapter", authors: "Dara Writer", title: "Channel models for dense networks", booktitle: "Handbook of Wireless Systems", editors: "Emil Editor", publisher: "Springer", address: "Cham, Switzerland", year: "2020", chapter: "4", pages: "101-135" },
  { kind: "chapter", authors: "Dara Writer", title: "Two editors", booktitle: "Big Book", editors: "Emil Editor\nFay Fixer", edition: "3rd", publisher: "Wiley", address: "Hoboken, NJ, USA", year: "2019", pages: "5-9" },
  { kind: "thesis", authors: "Farah Student", title: "Learning-based receivers for fading channels", degree: "phd", school: "Dept. Elect. Eng., Your Univ.", address: "City, Country", year: "2021" },
  { kind: "thesis", authors: "Gil Grad", title: "A small study", degree: "masters", school: "Univ. of Somewhere", year: "2018" },
  { kind: "website", authors: "Hana Host", title: "Writing LaTeX together", site: "LATO documentation", url: "https://example.org/lato/guide_one", accessed: "2024-12-01", year: "2024" },
  { kind: "website", organization: "World Wide Web Consortium", title: "Web accessibility guidelines", url: "https://www.w3.org/WAI/", accessed: "2025-03-15" },
  { kind: "standard", title: "IEEE Standard for Floating-Point Arithmetic", organization: "IEEE", number: "754-2019", year: "2019" },
  { kind: "patent", authors: "Gita Inventor", title: "Antenna array with adaptive spacing", country: "U.S.", number: "10 123 456", day: "12", month: "mar", year: "2019" },
];

const keys: string[] = [];
const bib = samples.map((r) => {
  const k = makeKey(r, keys);
  keys.push(k);
  return toBibtex(r, k);
}).join("\n");
const main = [
  "\\documentclass[journal]{IEEEtran}",
  "\\usepackage{verbatim}",
  "\\usepackage{url}",
  "\\begin{document}",
  `Cited: \\cite{${keys.join(",")}}.`,
  "\\bibliographystyle{IEEEtran}",
  "\\bibliography{refs}",
  "\\onecolumn\\clearpage BBL-START",
  "\\IfFileExists{\\jobname.bbl}{\\verbatiminput{\\jobname.bbl}}{}",
  "\\end{document}",
].join("\n");

const body = JSON.stringify({ main: "main.tex", engine: "pdflatex", files: [{ path: "main.tex", content: main }, { path: "refs.bib", content: bib }] });
const ts = Date.now().toString();
const sig = createHmac("sha256", process.env.FORGE_SECRET ?? "").update(`${ts}.`).update(body).digest("hex");
const res = await fetch(new URL("/compile", process.env.FORGE_URL ?? "http://127.0.0.1:8080"), { method: "POST", headers: { "content-type": "application/json", "x-forge-timestamp": ts, "x-forge-signature": sig }, body });
const out = (await res.json()) as { ok: boolean; pdf?: string; log?: string };
if (!out.pdf) throw new Error(`build failed:\n${out.log?.slice(-3000)}`);
const dir = process.env.OUT_DIR ?? "/tmp";
writeFileSync(`${dir}/ieee-refs.pdf`, Buffer.from(out.pdf, "base64"));
writeFileSync(`${dir}/ieee-refs.bib`, bib);
const text = execFileSync("pdftotext", [`${dir}/ieee-refs.pdf`, "-"], { encoding: "utf8" });
const [refsPart, bblPart = ""] = text.split("BBL-START");

// Entries from the PDF: "[n] …" up to the next "[n+1]".
const flat = refsPart.slice(refsPart.indexOf("[1]")).replace(/-\n/g, "-").replace(/\s+/g, " ");
const printed: string[] = [];
for (let n = 1; n <= samples.length; n++) {
  const a = flat.indexOf(`[${n}] `);
  const b = n < samples.length ? flat.indexOf(`[${n + 1}] `) : flat.length;
  // The last entry runs into the page number.
  printed.push(flat.slice(a + `[${n}] `.length, b).trim().replace(n === samples.length ? /\s\d+$/ : /$^/, ""));
}
// pdftotext drops hyphens at line ends and cannot read the underscore glyph,
// so those (and spaces) are ignored in the comparison.
const norm = (s: string) => s.replace(/[\s_-]+/g, "").replace(/[‘’]/g, "'");
let pass = 0;
const lines: string[] = [];
samples.forEach((r, i) => {
  let mine = previewText(r);
  // IEEEtran replaces a repeated author list with a long dash.
  const prev = i > 0 ? previewText(samples[i - 1]) : "";
  const who = (s: string) => s.slice(0, s.indexOf(", “"));
  if (printed[i]?.startsWith("——") && who(prev) === who(mine)) mine = "——" + mine.slice(who(mine).length);
  const ok = norm(mine) === norm(printed[i] ?? "");
  // Italics: each italic preview part must appear inside \emph{…} or \textit{…} in the .bbl.
  const bbl = bblPart.replace(/\s+/g, " ").replace(/(?<!\\(?:emph|textit))\{(?=[A-Za-z])|(?<=[A-Za-z])\}(?!\})/g, "");
  const italics = ieeePreview(r).filter((s) => s.italic).map((s) => s.text.trim()).filter(Boolean);
  const italicOk = italics.every((t) => {
    const first = t.split(" ")[0].replace(/[{}]/g, "");
    return new RegExp(`\\\\(emph|textit)\\{[^}]*${first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(bbl.replace(/[{}](?=[A-Za-z])/g, (m) => m));
  });
  if (ok && italicOk) pass++;
  lines.push(`${ok && italicOk ? "PASS" : "FAIL"} ${r.kind.padEnd(10)} ${keys[i]}`);
  lines.push(`  preview: ${mine}`);
  if (!ok) lines.push(`  printed: ${printed[i]}`);
  if (!italicOk) lines.push(`  italics not found in .bbl: ${italics.join(" | ")}`);
});
lines.push(`\n${pass}/${samples.length} references match the IEEEtran build exactly`);
console.log(lines.join("\n"));
if (process.env.SHOW_BBL) console.log(bblPart);
