/**
 * Reference builder: turns a filled-in form into a BibTeX entry for the
 * IEEEtran style, and shows how IEEE will print it. Pure functions, own code.
 *
 * The preview follows the IEEE Reference Guide as IEEEtran.bst sets it:
 * initials before surnames, "and" before the last author, titles of parts in
 * quotation marks, titles of whole works (journals, books, proceedings) in
 * italics, abbreviated months, and vol./no./pp./ch./ed. labels.
 */

export const REF_KINDS = ["article", "conference", "book", "chapter", "thesis", "website", "standard", "patent"] as const;
export type RefKind = (typeof REF_KINDS)[number];

export const KIND_NAMES: Record<RefKind, string> = {
  article: "Journal article",
  conference: "Conference paper",
  book: "Book",
  chapter: "Book chapter",
  thesis: "Thesis",
  website: "Website",
  standard: "Standard",
  patent: "Patent",
};

export type RefField =
  | "authors"
  | "title"
  | "journal"
  | "booktitle"
  | "volume"
  | "number"
  | "pages"
  | "month"
  | "day"
  | "year"
  | "doi"
  | "address"
  | "publisher"
  | "edition"
  | "editors"
  | "chapter"
  | "school"
  | "degree"
  | "url"
  | "site"
  | "accessed"
  | "organization"
  | "country";

export type RefInput = { kind: RefKind } & Partial<Record<RefField, string>>;

type FieldSpec = { field: RefField; label: string; hint?: string; required?: boolean; multiline?: boolean };

const AUTHORS: FieldSpec = { field: "authors", label: "Authors", hint: "One per line: First Last, or Last, First. {Org Name} for an organisation", required: true, multiline: true };
const TITLE: FieldSpec = { field: "title", label: "Title", required: true };
const YEAR: FieldSpec = { field: "year", label: "Year", required: true };
const MONTH: FieldSpec = { field: "month", label: "Month" };
const PAGES: FieldSpec = { field: "pages", label: "Pages", hint: "e.g. 379-423" };
const DOI: FieldSpec = { field: "doi", label: "DOI", hint: "e.g. 10.1109/5.771073" };

/** The form for each kind, in the order IEEE prints the parts. */
export const KIND_FIELDS: Record<RefKind, FieldSpec[]> = {
  article: [
    AUTHORS,
    TITLE,
    { field: "journal", label: "Journal", hint: "Abbreviated, e.g. IEEE Trans. Commun.", required: true },
    { field: "volume", label: "Volume" },
    { field: "number", label: "Issue" },
    PAGES,
    MONTH,
    YEAR,
    DOI,
  ],
  conference: [
    AUTHORS,
    TITLE,
    { field: "booktitle", label: "Conference", hint: "e.g. Proc. IEEE Int. Conf. Commun. (ICC)", required: true },
    { field: "address", label: "Location", hint: "City, Country" },
    MONTH,
    YEAR,
    PAGES,
    DOI,
  ],
  book: [
    AUTHORS,
    TITLE,
    { field: "edition", label: "Edition", hint: "e.g. 2nd" },
    { field: "address", label: "Place", hint: "City, State, Country" },
    { field: "publisher", label: "Publisher", required: true },
    YEAR,
  ],
  chapter: [
    AUTHORS,
    { ...TITLE, label: "Chapter title" },
    { field: "booktitle", label: "Book title", required: true },
    { field: "editors", label: "Editors", hint: "One per line", multiline: true },
    { field: "edition", label: "Edition" },
    { field: "address", label: "Place" },
    { field: "publisher", label: "Publisher", required: true },
    YEAR,
    { field: "chapter", label: "Chapter" },
    PAGES,
  ],
  thesis: [
    { ...AUTHORS, label: "Author" },
    TITLE,
    { field: "degree", label: "Degree", hint: "phd or masters" },
    { field: "school", label: "Department and university", hint: "e.g. Dept. Elect. Eng., Univ. of X", required: true },
    { field: "address", label: "Place" },
    YEAR,
  ],
  website: [
    { ...AUTHORS, required: false, hint: "One per line; leave empty and fill Organisation instead" },
    { field: "organization", label: "Organisation", hint: "When there is no named author" },
    TITLE,
    { field: "site", label: "Site or publisher" },
    { field: "url", label: "URL", required: true },
    { field: "accessed", label: "Accessed on", hint: "YYYY-MM-DD", required: true },
    { field: "year", label: "Year" },
  ],
  standard: [
    TITLE,
    { field: "organization", label: "Body", hint: "e.g. IEEE, ISO", required: true },
    { field: "number", label: "Standard number", hint: "e.g. 802.11-2020", required: true },
    YEAR,
  ],
  patent: [
    { ...AUTHORS, label: "Inventors" },
    TITLE,
    { field: "country", label: "Country", hint: "e.g. U.S.", required: true },
    { field: "number", label: "Patent number", required: true },
    { field: "day", label: "Day" },
    MONTH,
    YEAR,
  ],
};

export const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"] as const;
/** How IEEEtran prints each month. */
const MONTH_SHORT: Record<string, string> = {
  jan: "Jan.", feb: "Feb.", mar: "Mar.", apr: "Apr.", may: "May", jun: "Jun.",
  jul: "Jul.", aug: "Aug.", sep: "Sep.", oct: "Oct.", nov: "Nov.", dec: "Dec.",
};
const MONTH_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// --- Names -------------------------------------------------------------------

export type Person = { first: string; last: string };

/** "Claude E. Shannon", "Shannon, Claude E." or "van der Berg, Ann". */
export function parsePerson(line: string): Person | null {
  const s = line.replace(/\s+/g, " ").trim();
  if (!s) return null;
  // {World Health Organization}: a body, not a person; printed as written.
  const braced = /^\{(.+)\}$/.exec(s);
  if (braced) return { first: "", last: braced[1].trim() };
  if (s.includes(",")) {
    const [last, ...rest] = s.split(",");
    return { last: last.trim(), first: rest.join(",").trim() };
  }
  const parts = s.split(" ");
  if (parts.length === 1) return { first: "", last: parts[0] };
  // Lower-case particles (van, de, von, da …) belong to the surname.
  let i = parts.length - 1;
  while (i > 1 && /^[a-z]/.test(parts[i - 1])) i--;
  return { first: parts.slice(0, i).join(" "), last: parts.slice(i).join(" ") };
}

export function people(text: string | undefined): Person[] {
  return (text ?? "").split("\n").map(parsePerson).filter((p): p is Person => p !== null).slice(0, 100);
}

/** "Jean-Pierre Claude" -> "J.-P. C." as IEEE abbreviates given names. */
export function initials(first: string): string {
  return first
    .split(" ")
    .filter(Boolean)
    .map((word) =>
      word
        .split("-")
        .map((part) => {
          if (/^[A-Z]\.$/.test(part)) return part;
          const ch = [...part][0];
          return ch ? `${ch.toUpperCase()}.` : "";
        })
        .join("-"),
    )
    .join(" ");
}

const ieeeName = (p: Person) => (p.first ? `${initials(p.first)} ${p.last}` : p.last);

/** IEEEtran prints up to ten names, then the first followed by "et al.". */
function nameList(ps: Person[]): string {
  if (ps.length > 10) return `${ieeeName(ps[0])} et al.`;
  const n = ps.map(ieeeName);
  if (n.length <= 1) return n[0] ?? "";
  if (n.length === 2) return `${n[0]} and ${n[1]}`;
  return `${n.slice(0, -1).join(", ")}, and ${n[n.length - 1]}`;
}

// --- Preview ------------------------------------------------------------------

export type Segment = { text: string; italic?: boolean };

const clean = (v: string | undefined) => (v ?? "").replace(/\s+/g, " ").trim();
const pagesText = (v: string) => clean(v).replace(/\s*-{1,3}\s*|\s*–\s*/g, "–");
function pagesPart(v: string | undefined): string {
  const p = pagesText(v ?? "");
  if (!p) return "";
  return /[–,]/.test(p) ? `pp. ${p}` : `p. ${p}`;
}
function monthYear(r: RefInput, withDay = false): string {
  const m = r.month ? MONTH_SHORT[r.month] ?? clean(r.month) : "";
  const d = withDay ? clean(r.day) : "";
  const y = clean(r.year);
  if (m && d) return `${m} ${d}, ${y}`.trim().replace(/,$/, "");
  return [m, y].filter(Boolean).join(" ");
}
function accessedText(v: string | undefined): string {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(clean(v));
  if (!m) return clean(v);
  const mon = MONTH_SHORT[MONTHS[Number(m[2]) - 1] ?? ""] ?? "";
  return `${mon} ${Number(m[3])}, ${m[1]}`;
}
const editionText = (v: string | undefined) => {
  const e = clean(v);
  if (!e) return "";
  return /\bed\.?$/i.test(e) ? e : `${e} ed.`;
};

/** How the entry will read in an IEEE reference list (without the [n]). */
export function ieeePreview(r: RefInput): Segment[] {
  const out: Segment[] = [];
  const t = (text: string) => text && out.push({ text });
  const it = (text: string) => text && out.push({ text, italic: true });
  const authors = nameList(people(r.authors));
  const title = clean(r.title);
  const quoted = (s: string) => `“${s},”`;
  const doi = clean(r.doi) ? `, doi: ${clean(r.doi)}.` : ".";
  const list = (parts: string[]) => parts.filter(Boolean).join(", ");

  switch (r.kind) {
    case "article": {
      t(`${authors ? `${authors}, ` : ""}${title ? `${quoted(title)} ` : ""}`);
      it(clean(r.journal));
      const rest = list([clean(r.volume) && `vol. ${clean(r.volume)}`, clean(r.number) && `no. ${clean(r.number)}`, pagesPart(r.pages), monthYear(r)]);
      t(`${rest ? `, ${rest}` : ""}${doi}`);
      break;
    }
    case "conference": {
      t(`${authors ? `${authors}, ` : ""}${title ? `${quoted(title)} ` : ""}in `);
      it(clean(r.booktitle));
      const rest = list([clean(r.address), monthYear(r), pagesPart(r.pages)]);
      t(`${rest ? `, ${rest}` : ""}${doi}`);
      break;
    }
    case "book": {
      t(authors ? `${authors}, ` : "");
      it(title);
      const ed = editionText(r.edition);
      const pub = [clean(r.address), clean(r.publisher)].filter(Boolean).join(": ");
      t(`${ed ? `, ${ed}` : ""}${pub ? `${ed ? " " : ". "}${pub}` : ""}${clean(r.year) ? `, ${clean(r.year)}` : ""}.`);
      break;
    }
    case "chapter": {
      t(`${authors ? `${authors}, ` : ""}${title ? `${quoted(title)} ` : ""}in `);
      it(clean(r.booktitle));
      const eds = people(r.editors);
      const ed = editionText(r.edition);
      let s = ed ? `, ${ed}` : "";
      if (eds.length) s += `, ${nameList(eds)}, ${eds.length > 1 ? "Eds." : "Ed."}`;
      const pub = [clean(r.address), clean(r.publisher)].filter(Boolean).join(": ");
      if (pub) s += ` ${pub}`;
      const rest = list([clean(r.year), clean(r.chapter) && `ch. ${clean(r.chapter)}`, pagesPart(r.pages)]);
      t(`${s}${rest ? `, ${rest}` : ""}.`);
      break;
    }
    case "thesis": {
      const kind = /^m/i.test(clean(r.degree)) ? "Master’s thesis" : "Ph.D. dissertation";
      t(`${authors ? `${authors}, ` : ""}${title ? `${quoted(title)} ` : ""}${list([kind, clean(r.school), clean(r.address), clean(r.year)])}.`);
      break;
    }
    case "website": {
      const who = authors || clean(r.organization);
      const year = clean(r.year);
      let s = who ? `${who}.` : "";
      if (year) s += `${s ? " " : ""}(${year})`;
      if (title) s += `${s ? " " : ""}${title}.`;
      if (clean(r.site)) s += ` ${clean(r.site)}.`;
      if (clean(r.accessed)) s += ` Accessed: ${accessedText(r.accessed)}.`;
      s += ` [Online]. Available: ${clean(r.url)}`;
      t(s.trim());
      break;
    }
    case "standard": {
      it(title);
      t(`, ${[clean(r.organization) ? `${clean(r.organization)} Std.` : "Std.", clean(r.number)].filter(Boolean).join(" ")}${clean(r.year) ? `, ${clean(r.year)}` : ""}.`);
      break;
    }
    case "patent": {
      t(`${authors ? `${authors}, ` : ""}${title ? `${quoted(title)} ` : ""}${clean(r.country)} Patent ${clean(r.number)}${monthYear(r, true) ? `, ${monthYear(r, true)}` : ""}.`);
      break;
    }
  }
  // Merge neighbours of the same style.
  const merged: Segment[] = [];
  for (const s of out) {
    const last = merged[merged.length - 1];
    if (last && Boolean(last.italic) === Boolean(s.italic)) last.text += s.text;
    else merged.push({ ...s });
  }
  return merged;
}

export const previewText = (r: RefInput) => ieeePreview(r).map((s) => s.text).join("");

// --- Checks -------------------------------------------------------------------

export function missingFields(r: RefInput): string[] {
  const missing = KIND_FIELDS[r.kind].filter((f) => f.required && !clean(r[f.field])).map((f) => f.label);
  if (r.kind === "website" && !clean(r.authors) && !clean(r.organization)) missing.unshift("Authors or Organisation");
  return missing;
}

// --- BibTeX -------------------------------------------------------------------

/** Escapes text typed as plain words so LaTeX prints it as written. */
export function bibText(v: string): string {
  return clean(v)
    .replace(/\\/g, "\u0000")
    .replace(/([&%$#_{}])/g, "\\$1")
    .replace(/~/g, "\\textasciitilde{}")
    .replace(/\^/g, "\\textasciicircum{}")
    .replace(/\u0000/g, "\\textbackslash{}");
}

/** Keeps acronyms and words like "LaTeX" capitalised in styles that lower-case titles. */
export function protectCaps(escaped: string): string {
  // A word with a capital after its first letter (IEEE, MIMO, LaTeX, 5G) is
  // wrapped in braces; commands like \textbackslash{} are left alone.
  return escaped.replace(/(^|[\s(/-])([A-Za-z0-9]+)(?=$|[\s),:;.?!/-])/g, (m, pre: string, word: string) =>
    /^.+[A-Z]/.test(word) ? `${pre}{${word}}` : m,
  );
}

const bibPerson = (p: Person) => {
  const last = bibText(p.last);
  const first = bibText(p.first);
  return first ? `${last}, ${first}` : `{${last}}`;
};
const bibPeople = (ps: Person[]) => ps.map(bibPerson).join(" and ");

/** URLs and DOIs go in verbatim-safe form: only braces and backslashes are refused. */
const safeUrl = (v: string | undefined) => clean(v).replace(/[{}\\\s]/g, "");

/** A short citation key: surname, year and the first real word of the title. */
export function makeKey(r: RefInput, taken: Iterable<string> = []): string {
  const first = people(r.authors)[0]?.last || clean(r.organization) || clean(r.kind);
  const ascii = (s: string) =>
    s
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  const stop = new Set(["a", "an", "the", "on", "of", "for", "and", "in", "to", "with", "towards", "toward"]);
  const word = clean(r.title).split(" ").map(ascii).find((w) => w.length > 1 && !stop.has(w)) ?? "";
  const base = `${ascii(first).slice(0, 20) || "ref"}${(clean(r.year).match(/\d{4}/)?.[0] ?? "")}${word.slice(0, 12)}` || "ref";
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let i = 0; i < 26; i++) {
    const k = base + String.fromCharCode(97 + i);
    if (!used.has(k)) return k;
  }
  let n = 2;
  while (used.has(`${base}${n}`)) n++;
  return `${base}${n}`;
}

export const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_:.\-]{0,63}$/;

/** The BibTeX entry, laid out the way the starter .bib files are. */
export function toBibtex(r: RefInput, key: string): string {
  const f: Array<[string, string]> = [];
  const add = (name: string, value: string | undefined, raw = false) => {
    const v = raw ? value ?? "" : bibText(value ?? "");
    if (v) f.push([name, v]);
  };
  const title = (v: string | undefined) => protectCaps(bibText(v ?? ""));
  const authors = people(r.authors);
  const addAuthors = () => authors.length && f.push(["author", bibPeople(authors)]);
  const pages = clean(r.pages).replace(/\s*[-–—]+\s*/g, "--");
  const addDoi = () => {
    const d = safeUrl(r.doi).replace(/^https?:\/\/(dx\.)?doi\.org\//i, "");
    // IEEEtran ignores the doi field, so the DOI is also written as a note,
    // which it prints at the end as IEEE asks.
    if (d) f.push(["doi", d], ["note", `doi: ${bibText(d)}`]);
  };

  let type: string;
  switch (r.kind) {
    case "article":
      type = "article";
      addAuthors();
      f.push(["title", title(r.title)]);
      add("journal", r.journal);
      add("volume", r.volume);
      add("number", r.number);
      add("pages", bibText(pages), true);
      break;
    case "conference":
      type = "inproceedings";
      addAuthors();
      f.push(["title", title(r.title)]);
      f.push(["booktitle", protectCaps(bibText(r.booktitle ?? ""))]);
      add("address", r.address);
      add("pages", bibText(pages), true);
      break;
    case "book":
      type = "book";
      addAuthors();
      f.push(["title", title(r.title)]);
      add("edition", r.edition);
      add("publisher", r.publisher);
      add("address", r.address);
      break;
    case "chapter":
      type = "incollection";
      addAuthors();
      f.push(["title", title(r.title)]);
      f.push(["booktitle", protectCaps(bibText(r.booktitle ?? ""))]);
      if (people(r.editors).length) f.push(["editor", bibPeople(people(r.editors))]);
      add("edition", r.edition);
      add("publisher", r.publisher);
      add("address", r.address);
      add("chapter", r.chapter);
      add("pages", bibText(pages), true);
      break;
    case "thesis":
      type = /^m/i.test(clean(r.degree)) ? "mastersthesis" : "phdthesis";
      addAuthors();
      f.push(["title", title(r.title)]);
      add("school", r.school);
      add("address", r.address);
      break;
    case "website":
      type = "electronic";
      if (authors.length) addAuthors();
      else if (clean(r.organization)) f.push(["author", `{${bibText(r.organization ?? "")}}`]);
      f.push(["title", title(r.title)]);
      add("howpublished", r.site);
      if (safeUrl(r.url)) f.push(["url", safeUrl(r.url)]);
      if (clean(r.accessed)) f.push(["note", `Accessed: ${bibText(accessedText(r.accessed))}`]);
      break;
    case "standard":
      type = "standard";
      f.push(["title", title(r.title)]);
      add("organization", r.organization);
      add("number", r.number);
      break;
    case "patent":
      type = "patent";
      addAuthors();
      f.push(["title", title(r.title)]);
      add("nationality", r.country);
      add("number", r.number);
      add("day", r.day);
      break;
  }
  if (r.month && (MONTHS as readonly string[]).includes(r.month) && r.kind !== "book" && r.kind !== "chapter" && r.kind !== "thesis") {
    f.push(["month", r.month]);
  }
  add("year", r.year);
  if (r.kind === "article" || r.kind === "conference") addDoi();

  const width = Math.max(...f.map(([n]) => n.length));
  const body = f
    .filter(([, v]) => v)
    .map(([n, v]) => `  ${n.padEnd(width)} = ${n === "month" ? v : `{${v}}`}`)
    .join(",\n");
  return `@${type}{${key},\n${body}\n}\n`;
}

/** Month name for the form's select. */
export const monthLabel = (m: string) => MONTH_LONG[MONTHS.indexOf(m as (typeof MONTHS)[number])] ?? m;
