/**
 * Finds the words in LaTeX source that a reader would see, so only those are
 * spell checked. Left out: commands, comments, maths, code, labels,
 * references, citations, file names, options in [brackets], environment
 * names and the preamble.
 */

export type WordAt = { from: number; to: number; word: string };
type Range = [number, number];

/** Commands whose arguments are names, keys, paths or settings, not prose. */
const NON_PROSE_ARGS = new Set([
  "label", "ref", "eqref", "pageref", "autoref", "cref", "Cref", "crefrange", "nameref", "vref", "labelcref", "subref",
  "cite", "citep", "citet", "citealp", "citealt", "citeauthor", "citeyear", "parencite", "textcite", "autocite", "footcite",
  "nocite", "usepackage", "RequirePackage", "documentclass", "includegraphics", "input", "include", "subfile",
  "includeonly", "bibliography", "bibliographystyle", "addbibresource", "url", "href", "vspace", "hspace",
  "setlength", "addtolength", "setcounter", "addtocounter", "newcommand", "renewcommand", "providecommand",
  "newenvironment", "renewenvironment", "newtheorem", "DeclareMathOperator", "def", "pagestyle", "thispagestyle",
  "pagenumbering", "color", "textcolor", "colorbox", "definecolor", "hypersetup", "geometry", "graphicspath",
  "bibitem", "index", "linespread", "fontsize", "selectfont", "tikzset", "pgfplotsset", "lstset", "captionsetup",
  "cline", "verb", "lstinline", "mintinline", "texttt", "path", "SI", "si", "num", "ang", "qty", "unit",
  "multicolumn", "multirow", "rowcolor", "cellcolor", "setmainfont", "setsansfont", "setmonofont", "newfontfamily",
  "author", "date", "email", "affiliation", "institute", "keywords", "doi", "orcid",
]);

/** For these, only the first argument is a key; later ones are prose. */
const FIRST_ARG_ONLY = new Set(["href", "textcolor", "colorbox", "multicolumn", "multirow"]);

const MATH_ENVS = /^(equation|align|alignat|gather|multline|flalign|eqnarray|displaymath|math|split|cases|matrix|pmatrix|bmatrix|vmatrix|Bmatrix|Vmatrix|array|subequations)\*?$/;
const CODE_ENVS = /^(verbatim|lstlisting|minted|tikzpicture|tikzcd|pgfpicture|comment|filecontents|Verbatim|alltt|axis)\*?$/;

function matchBrace(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Ranges of the text that are not prose, sorted and merged. */
export function nonProseRanges(text: string): Range[] {
  const ranges: Range[] = [];
  const add = (a: number, b: number) => {
    if (b > a) ranges.push([a, b]);
  };

  // Preamble: everything up to and including \begin{document}.
  const begin = text.indexOf("\\begin{document}");
  if (begin >= 0) add(0, begin + "\\begin{document}".length);

  // Comments (a % not escaped by a backslash).
  for (const m of text.matchAll(/(^|[^\\])((?:\\\\)*)%[^\n]*/g)) {
    const start = m.index + m[1].length + m[2].length;
    add(start, m.index + m[0].length);
  }

  // Maths and code environments, whole.
  for (const m of text.matchAll(/\\begin\s*\{([a-zA-Z*]+)\}/g)) {
    const env = m[1];
    if (!MATH_ENVS.test(env) && !CODE_ENVS.test(env)) continue;
    const endTag = `\\end{${env}}`;
    const end = text.indexOf(endTag, m.index + m[0].length);
    add(m.index, end < 0 ? text.length : end + endTag.length);
  }

  // Inline and display maths.
  for (const m of text.matchAll(/\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|(?<!\\)\$(?:\\\$|[^$])*?(?<!\\)\$/g)) {
    add(m.index, m.index + m[0].length);
  }

  // Commands: the name, options in [brackets], and arguments that aren't prose.
  for (const m of text.matchAll(/\\([a-zA-Z@]+)\*?/g)) {
    const name = m[1];
    let j = m.index + m[0].length;
    add(m.index, j);
    if (name === "begin" || name === "end") {
      // \begin{env}[opt]{spec}: the name and its settings.
      let k = j;
      while (k < text.length && /\s/.test(text[k]) && text[k] !== "\n") k++;
      if (text[k] === "{") {
        const close = matchBrace(text, k);
        if (close > 0) {
          add(k, close + 1);
          j = close + 1;
          if (name === "begin") {
            for (;;) {
              let q = j;
              while (q < text.length && text[q] === " ") q++;
              if (text[q] === "[") {
                const c = text.indexOf("]", q);
                if (c < 0) break;
                add(q, c + 1);
                j = c + 1;
              } else if (text[q] === "{") {
                const c = matchBrace(text, q);
                if (c < 0 || c - q > 200) break;
                add(q, c + 1);
                j = c + 1;
              } else break;
            }
          }
        }
      }
      continue;
    }
    // Options right after the name.
    for (;;) {
      let q = j;
      while (q < text.length && text[q] === " ") q++;
      if (text[q] !== "[") break;
      const c = text.indexOf("]", q);
      if (c < 0 || c - q > 500) break;
      add(q, c + 1);
      j = c + 1;
    }
    if (name === "verb") {
      const delim = text[j];
      const end = delim ? text.indexOf(delim, j + 1) : -1;
      if (end > 0) add(j, end + 1);
      continue;
    }
    if (!NON_PROSE_ARGS.has(name)) continue;
    let q = j;
    while (q < text.length && /\s/.test(text[q]) && text[q] !== "\n") q++;
    if (text[q] !== "{") continue;
    const close = matchBrace(text, q);
    if (close < 0) continue;
    add(q, close + 1);
    if (FIRST_ARG_ONLY.has(name)) continue;
    // Skip any further arguments too (\newcommand{\x}[1]{…}, \setlength{a}{b}).
    let r = close + 1;
    for (let n = 0; n < 3; n++) {
      while (r < text.length && text[r] === " ") r++;
      if (text[r] === "[") {
        const c = text.indexOf("]", r);
        if (c < 0) break;
        add(r, c + 1);
        r = c + 1;
        continue;
      }
      if (text[r] !== "{") break;
      const c = matchBrace(text, r);
      if (c < 0) break;
      add(r, c + 1);
      r = c + 1;
    }
  }

  ranges.sort((a, b) => a[0] - b[0]);
  const merged: Range[] = [];
  for (const r of ranges) {
    const last = merged.at(-1);
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

const WORD = /[\p{L}][\p{L}\p{M}]*(?:['’][\p{L}\p{M}]+)*/gu;

/** Words worth checking inside [from, to). `skip` comes from nonProseRanges. */
export function proseWords(text: string, skip: Range[], from = 0, to = text.length): WordAt[] {
  const out: WordAt[] = [];
  // First skip range that ends after `from`.
  let lo = 0;
  let hi = skip.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (skip[mid][1] <= from) lo = mid + 1;
    else hi = mid;
  }
  let si = lo;
  const re = new RegExp(WORD.source, "gu");
  re.lastIndex = from;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && m.index < to) {
    const a = m.index;
    const b = a + m[0].length;
    while (si < skip.length && skip[si][1] <= a) si++;
    if (si < skip.length && skip[si][0] < b) continue; // overlaps a non-prose range
    const w = m[0];
    // Glued to a backslash, digit or underscore: part of a name, not a word.
    const before = text[a - 1];
    const after = text[b];
    if (before === "\\" || before === "_" || /\d/.test(before ?? "") || after === "_" || /\d/.test(after ?? "")) continue;
    if (w.length < 2) continue;
    if (w === w.toUpperCase()) continue; // acronyms: LASER, DNA
    if (/\p{Lu}/u.test(w.slice(1)) && !/^\p{Lu}[\p{Ll}\p{M}]+(?:['’]\p{L}+)?$/u.test(w)) continue; // camelCase names
    out.push({ from: a, to: b, word: w });
  }
  return out;
}
