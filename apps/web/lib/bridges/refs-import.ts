/**
 * Reference-manager import: libraries exported from Zotero, Mendeley,
 * EndNote, JabRef and others, as BibTeX (.bib), RIS (.ris) or CSL-JSON
 * (.json), turned into BibTeX entries for the project. Pure code, own parsers.
 */
import { KIND_NAMES, MONTHS, makeKey, previewText, toBibtex, type RefInput, type RefKind } from "@/lib/tex/ieee-ref";

export type ImportedRef = {
  key: string;
  /** Kind as shown to the person, e.g. "Journal article". */
  kind: string;
  /** One-line IEEE-style preview (BibTeX passed through shows its title). */
  preview: string;
  bibtex: string;
};

export type LibraryFormat = "bibtex" | "ris" | "csl-json";

export function detectFormat(text: string): LibraryFormat | null {
  const t = text.replace(/^﻿/, "").trimStart();
  if (t.startsWith("[") || t.startsWith("{")) return "csl-json";
  if (/^TY {2}- /m.test(t)) return "ris";
  if (/@[a-zA-Z]+\s*[{(]/.test(t)) return "bibtex";
  return null;
}

const MAX_REFS = 5000;

// --- BibTeX (passed through as written) ---------------------------------------

/** Splits a .bib file into entries by matching braces; @comment/@preamble/@string kept as they are. */
export function splitBibtex(text: string): { type: string; key: string; raw: string }[] {
  const out: { type: string; key: string; raw: string }[] = [];
  const re = /@([a-zA-Z]+)\s*([{(])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && out.length < MAX_REFS) {
    const open = m[2];
    const close = open === "{" ? "}" : ")";
    let depth = 0;
    let i = m.index + m[0].length - 1;
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === open || (open === "(" && c === "{")) depth++;
      else if (c === close || (open === "(" && c === "}")) {
        depth--;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) break; // unterminated: stop rather than guess
    const raw = text.slice(m.index, i + 1);
    const type = m[1].toLowerCase();
    const key = type === "comment" || type === "preamble" || type === "string" ? "" : (/^@[a-zA-Z]+\s*[{(]\s*([^,\s]+)\s*,/.exec(raw)?.[1] ?? "");
    out.push({ type, key, raw });
    re.lastIndex = i + 1;
  }
  return out;
}

function bibField(raw: string, name: string): string {
  const m = new RegExp(`\\b${name}\\s*=\\s*([{"])`, "i").exec(raw);
  if (!m) return "";
  let depth = 0;
  let i = m.index + m[0].length - 1;
  const start = i + 1;
  if (m[1] === '"') {
    const end = raw.indexOf('"', start);
    return end > 0 ? raw.slice(start, end) : "";
  }
  for (; i < raw.length; i++) {
    if (raw[i] === "{") depth++;
    else if (raw[i] === "}" && --depth === 0) break;
  }
  return raw.slice(start, i).replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
}

function fromBibtex(text: string): ImportedRef[] {
  return splitBibtex(text)
    .filter((e) => e.key)
    .map((e) => ({
      key: e.key,
      kind: e.type,
      preview: [bibField(e.raw, "author").split(/\s+and\s+/i)[0], bibField(e.raw, "title"), bibField(e.raw, "year")].filter(Boolean).join(", "),
      bibtex: `${e.raw.trim()}\n`,
    }));
}

// --- RIS -----------------------------------------------------------------------

const RIS_KIND: Record<string, RefKind> = {
  JOUR: "article", JFULL: "article", MGZN: "article", NEWS: "article", EJOUR: "article", ABST: "article", INPR: "article",
  CONF: "conference", CPAPER: "conference",
  BOOK: "book", EBOOK: "book", EDBOOK: "book",
  CHAP: "chapter", ECHAP: "chapter",
  THES: "thesis",
  ELEC: "website", WEB: "website", BLOG: "website",
  STAND: "standard",
  PAT: "patent",
};

type Fields = Record<string, string[]>;

export function parseRis(text: string): Fields[] {
  const records: Fields[] = [];
  let cur: Fields | null = null;
  let lastTag = "";
  for (const line of text.replace(/^﻿/, "").split(/\r?\n/)) {
    const m = /^([A-Z][A-Z0-9])  -( (.*))?$/.exec(line);
    if (!m) {
      // Continuation of the previous field.
      if (cur && lastTag && line.trim()) cur[lastTag][cur[lastTag].length - 1] += ` ${line.trim()}`;
      continue;
    }
    const [, tag, , value = ""] = m;
    if (tag === "TY") {
      cur = { TY: [value.trim()] };
      lastTag = "TY";
    } else if (tag === "ER") {
      if (cur) records.push(cur);
      cur = null;
      if (records.length >= MAX_REFS) break;
    } else if (cur) {
      (cur[tag] ??= []).push(value.trim());
      lastTag = tag;
    }
  }
  return records;
}

function risDate(f: Fields): { year?: string; month?: string; day?: string } {
  const raw = f.PY?.[0] || f.DA?.[0] || f.Y1?.[0] || "";
  const m = /(\d{4})(?:[/-](\d{1,2}))?(?:[/-](\d{1,2}))?/.exec(raw);
  if (!m) return {};
  return { year: m[1], month: m[2] ? MONTHS[Number(m[2]) - 1] : undefined, day: m[3] ? String(Number(m[3])) : undefined };
}

function risToRef(f: Fields): RefInput | null {
  const kind = RIS_KIND[f.TY?.[0] ?? ""];
  const first = (...tags: string[]) => tags.map((t) => f[t]?.[0]).find(Boolean) ?? "";
  const title = first("TI", "T1", "CT");
  if (!title) return null;
  const authors = [...(f.AU ?? []), ...(f.A1 ?? [])].join("\n");
  const pages = f.SP?.[0] ? (f.EP?.[0] ? `${f.SP[0]}-${f.EP[0]}` : f.SP[0]) : "";
  const { year, month, day } = risDate(f);
  const base = { authors, title, year, month, pages, doi: first("DO"), url: first("UR", "L2") };
  switch (kind ?? "article") {
    case "article":
      return { kind: "article", ...base, journal: first("JO", "JF", "T2", "J2", "JA"), volume: first("VL"), number: first("IS") };
    case "conference":
      return { kind: "conference", ...base, booktitle: first("T2", "BT", "C3", "JO"), address: first("CY", "C1") };
    case "book":
      return { kind: "book", ...base, publisher: first("PB"), address: first("CY"), edition: first("ET") };
    case "chapter":
      return { kind: "chapter", ...base, booktitle: first("T2", "BT"), editors: [...(f.A2 ?? []), ...(f.ED ?? [])].join("\n"), publisher: first("PB"), address: first("CY") };
    case "thesis":
      return { kind: "thesis", ...base, school: first("PB", "IN"), degree: /master|m\.?s\b|msc/i.test(first("M3")) ? "masters" : "phd", address: first("CY") };
    case "website":
      return { kind: "website", ...base, site: first("T2", "PB"), accessed: isoDay(first("Y2")) };
    case "standard":
      return { kind: "standard", title, organization: first("PB", "AU"), number: first("SN", "M1"), year };
    case "patent":
      return { kind: "patent", ...base, country: first("CY") || "U.S.", number: first("M1", "SN", "IS"), day };
  }
  return null;
}

const isoDay = (v: string) => {
  const m = /(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(v);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : "";
};

// --- CSL-JSON ------------------------------------------------------------------

type CslName = { family?: string; given?: string; literal?: string };
type CslItem = Record<string, unknown> & { type?: string; title?: string; author?: CslName[]; editor?: CslName[] };

const CSL_KIND: Record<string, RefKind> = {
  "article-journal": "article", "article-magazine": "article", "article-newspaper": "article", article: "article",
  "paper-conference": "conference",
  book: "book",
  chapter: "chapter",
  thesis: "thesis",
  webpage: "website", "post-weblog": "website", post: "website",
  standard: "standard",
  patent: "patent",
};

const cslNames = (ns: unknown) =>
  Array.isArray(ns)
    ? ns
        .slice(0, 100)
        .map((n: CslName) => (n.literal ? `{${n.literal}}` : n.family ? `${n.family}, ${n.given ?? ""}`.replace(/, $/, "") : ""))
        .filter(Boolean)
        .join("\n")
    : "";
const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");
function cslDate(v: unknown): { year?: string; month?: string; day?: string } {
  const parts = (v as { "date-parts"?: unknown[][] } | undefined)?.["date-parts"]?.[0];
  if (!Array.isArray(parts) || !parts[0]) return {};
  return { year: str(parts[0]), month: parts[1] ? MONTHS[Number(parts[1]) - 1] : undefined, day: parts[2] ? str(parts[2]) : undefined };
}

function cslToRef(it: CslItem): RefInput | null {
  const title = str(it.title);
  if (!title) return null;
  const kind = CSL_KIND[str(it.type)] ?? "article";
  const { year, month, day } = cslDate(it.issued);
  const acc = cslDate(it.accessed);
  const base = { authors: cslNames(it.author), title, year, month, pages: str(it.page), doi: str(it.DOI), url: str(it.URL) };
  const container = str(it["container-title"]);
  switch (kind) {
    case "article":
      return { kind, ...base, journal: str(it["container-title-short"]) || container, volume: str(it.volume), number: str(it.issue) };
    case "conference":
      return { kind, ...base, booktitle: container || str(it["event-title"]), address: str(it["event-place"]) || str(it["publisher-place"]) };
    case "book":
      return { kind, ...base, publisher: str(it.publisher), address: str(it["publisher-place"]), edition: str(it.edition) };
    case "chapter":
      return { kind, ...base, booktitle: container, editors: cslNames(it.editor), publisher: str(it.publisher), address: str(it["publisher-place"]) };
    case "thesis":
      return { kind, ...base, school: str(it.publisher), degree: /master/i.test(str(it.genre)) ? "masters" : "phd", address: str(it["publisher-place"]) };
    case "website":
      return {
        kind,
        ...base,
        site: container || str(it.publisher),
        accessed: acc.year ? `${acc.year}-${String(MONTHS.indexOf((acc.month ?? "jan") as (typeof MONTHS)[number]) + 1).padStart(2, "0")}-${(acc.day ?? "1").padStart(2, "0")}` : "",
      };
    case "standard":
      return { kind, title, organization: str(it.publisher) || str(it.authority), number: str(it.number), year };
    case "patent":
      return { kind, ...base, country: str(it.jurisdiction) || "U.S.", number: str(it.number), day };
  }
  return null;
}

// --- Common ----------------------------------------------------------------------

/** A URL field that IEEEtran shows, for kinds whose form has none. */
function withUrl(bib: string, r: RefInput): string {
  if (!r.url || r.kind === "website" || /\n\s+url\s+=/.test(bib)) return bib;
  const url = r.url.replace(/[{}\\\s]/g, "");
  return url ? bib.replace(/\n}\n$/, `,\n  url = {${url}}\n}\n`) : bib;
}

function toImported(refs: RefInput[], taken: Set<string>): ImportedRef[] {
  return refs.map((r) => {
    const key = makeKey(r, taken);
    taken.add(key);
    return { key, kind: KIND_NAMES[r.kind], preview: previewText(r), bibtex: withUrl(toBibtex(r, key), r) };
  });
}

export type LibraryResult = { format: LibraryFormat; refs: ImportedRef[]; duplicates: string[]; unreadable: number };

/**
 * Reads a library export. Keys already in the project are left out (listed
 * as duplicates) for BibTeX, and avoided for RIS and CSL-JSON, so no
 * existing \cite changes meaning.
 */
export function readLibrary(text: string, existingKeys: Iterable<string> = []): LibraryResult {
  const format = detectFormat(text);
  if (!format) throw new Error("That doesn't look like a BibTeX, RIS or CSL-JSON file.");
  const taken = new Set(existingKeys);
  if (format === "bibtex") {
    const all = fromBibtex(text);
    const refs: ImportedRef[] = [];
    const duplicates: string[] = [];
    for (const r of all) {
      if (taken.has(r.key)) duplicates.push(r.key);
      else {
        taken.add(r.key);
        refs.push(r);
      }
    }
    return { format, refs, duplicates, unreadable: 0 };
  }
  let items: (RefInput | null)[];
  if (format === "ris") items = parseRis(text).map(risToRef);
  else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.replace(/^﻿/, ""));
    } catch {
      throw new Error("That JSON file couldn't be read.");
    }
    const list = Array.isArray(parsed) ? parsed : (parsed as { items?: unknown[] })?.items;
    if (!Array.isArray(list)) throw new Error("That JSON file isn't a CSL-JSON list of references.");
    items = list.slice(0, MAX_REFS).map((x) => (x && typeof x === "object" ? cslToRef(x as CslItem) : null));
  }
  const good = items.filter((r): r is RefInput => r !== null);
  return { format, refs: toImported(good, taken), duplicates: [], unreadable: items.length - good.length };
}

