/**
 * Reads a project's LaTeX source (no TeX run needed) for the editor's
 * helpers: labels and user-defined commands for Smart assist, the document
 * outline, and the word count.
 *
 * This is a careful reading of the source, not a TeX engine: macros that
 * build headings or text indirectly are not expanded.
 */

export type Label = { name: string; file: string; line: number; context: string };
export type UserCommand = { name: string; args: number; file: string };
export type OutlineEntry = { level: number; kind: string; title: string; file: string; line: number; starred: boolean };
export type WordCount = {
  words: number; // running text
  headings: number; // words in headings
  captions: number; // words in figure and table captions
  footnotes: number; // words in footnotes
  inlineMath: number;
  displayMath: number;
  files: number; // files read
  bySection: Array<{ title: string; file: string; line: number; words: number }>;
};

/** Blanks out comments, keeping every line and column where it was. */
export function stripComments(text: string): string {
  return text.replace(/(^|[^\\])((?:\\\\)*)%.*$/gm, (_m, a: string, b: string) => a + b);
}

/** Index of the brace that closes the group opened at `open` (or -1). */
export function matchBrace(text: string, open: number): number {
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

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

function lineOf(starts: number[], pos: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

/** Turns a heading's source into plain text: "\emph{Big} ideas" -> "Big ideas". */
export function plainTitle(src: string): string {
  return src
    .replace(/\\(?:label|index|footnote|cite\w*|ref)\s*\{[^{}]*\}/g, "")
    .replace(/\\(?:texorpdfstring)\s*\{([^{}]*)\}\s*\{[^{}]*\}/g, "$1")
    .replace(/\$([^$]*)\$/g, "$1")
    .replace(/\\[a-zA-Z@]+\*?\s*(\[[^\]]*\])?/g, "")
    .replace(/\\(.)/g, "$1")
    .replace(/[{}~]/g, (ch) => (ch === "~" ? " " : ""))
    .replace(/\s+/g, " ")
    .trim();
}

const SECTION_LEVELS: Record<string, number> = {
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5,
  subparagraph: 6,
};

/** Labels, user commands and headings of one file. */
export function scanFile(file: string, raw: string) {
  const text = stripComments(raw);
  const starts = lineStarts(text);
  const labels: Label[] = [];
  const commands: UserCommand[] = [];
  const environments: string[] = [];
  const headings: OutlineEntry[] = [];

  for (const m of text.matchAll(/\\label\s*\{([^{}\s]+)\}/g)) {
    const line = lineOf(starts, m.index);
    const lineText = text.slice(starts[line - 1], starts[line] ?? text.length).trim();
    labels.push({ name: m[1], file, line, context: plainTitle(lineText).slice(0, 60) });
  }
  for (const m of text.matchAll(/\\(?:re)?newcommand\*?\s*\{?\\([a-zA-Z@]+)\}?\s*(?:\[(\d)\])?/g)) {
    commands.push({ name: m[1], args: m[2] ? Number(m[2]) : 0, file });
  }
  for (const m of text.matchAll(/\\(?:DeclareMathOperator\*?|def)\s*\{?\\([a-zA-Z@]+)\}?/g)) {
    commands.push({ name: m[1], args: 0, file });
  }
  for (const m of text.matchAll(/\\(?:newenvironment|newtheorem)\*?\s*\{([a-zA-Z*]+)\}/g)) environments.push(m[1]);

  for (const m of text.matchAll(/\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)(\*?)\s*(?:\[[^\]]*\])?\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const close = matchBrace(text, open);
    if (close < 0) continue;
    headings.push({
      level: SECTION_LEVELS[m[1]],
      kind: m[1],
      title: plainTitle(text.slice(open + 1, close)) || "(untitled)",
      file,
      line: lineOf(starts, m.index),
      starred: m[2] === "*",
    });
  }
  return { labels, commands, environments, headings };
}

/** Finds the project file that \input{name} or \include{name} means. */
export function resolveInput(name: string, from: string, paths: Set<string>): string | null {
  const clean = name.trim().replace(/^\.\//, "");
  const dir = from.includes("/") ? from.slice(0, from.lastIndexOf("/") + 1) : "";
  for (const candidate of [clean, `${clean}.tex`, dir + clean, `${dir}${clean}.tex`]) {
    if (paths.has(candidate)) return candidate;
  }
  return null;
}

type Piece = { file: string; text: string; offset: number };

/**
 * The document in reading order: the main file with every \input, \include
 * and \subfile replaced by that file's text (cycles and missing files are
 * skipped). Returns the pieces, each tagged with its file.
 */
export function readingOrder(main: string, files: Map<string, string>, limit = 200): Piece[] {
  const paths = new Set(files.keys());
  const out: Piece[] = [];
  const visit = (file: string, stack: string[]) => {
    if (stack.includes(file) || stack.length > 20 || out.length > limit * 4) return;
    const raw = files.get(file);
    if (raw === undefined) return;
    const text = stripComments(raw);
    const re = /\\(?:input|include|subfile)\s*\{([^{}]+)\}/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      out.push({ file, text: text.slice(last, m.index), offset: last });
      const target = resolveInput(m[1], file, paths);
      if (target) visit(target, [...stack, file]);
      last = m.index + m[0].length;
    }
    out.push({ file, text: text.slice(last), offset: last });
  };
  visit(main, []);
  return out;
}

/** The document outline, following \input/\include from the main file. */
export function buildOutline(main: string, files: Map<string, string>): OutlineEntry[] {
  const pieces = readingOrder(main, files);
  const result: OutlineEntry[] = [];
  const seen = new Set<string>();
  const starts = new Map<string, number[]>();
  for (const p of pieces) {
    const full = stripComments(files.get(p.file) ?? "");
    if (!starts.has(p.file)) starts.set(p.file, lineStarts(full));
    const s = starts.get(p.file)!;
    for (const m of p.text.matchAll(/\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)(\*?)\s*(?:\[[^\]]*\])?\s*\{/g)) {
      const at = p.offset + m.index;
      const key = `${p.file}:${at}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const open = at + m[0].length - 1;
      const close = matchBrace(full, open);
      if (close < 0) continue;
      result.push({
        level: SECTION_LEVELS[m[1]],
        kind: m[1],
        title: plainTitle(full.slice(open + 1, close)) || "(untitled)",
        file: p.file,
        line: lineOf(s, at),
        starred: m[2] === "*",
      });
    }
  }
  return result;
}

// --- Word count -----------------------------------------------------------

/** Commands whose arguments are not running text. */
const SKIP_ARGS = new Set([
  "label", "ref", "eqref", "pageref", "autoref", "cref", "Cref", "nameref", "cite", "citep", "citet", "citealp",
  "parencite", "textcite", "autocite", "footcite", "nocite", "usepackage", "RequirePackage", "documentclass",
  "includegraphics", "input", "include", "subfile", "includeonly", "bibliography", "bibliographystyle",
  "addbibresource", "url", "vspace", "hspace", "setlength", "addtolength", "setcounter", "addtocounter",
  "newcommand", "renewcommand", "providecommand", "newenvironment", "renewenvironment", "newtheorem",
  "DeclareMathOperator", "def", "pagestyle", "thispagestyle", "pagenumbering", "begin", "end", "color",
  "hypersetup", "geometry", "graphicspath", "definecolor", "bibitem", "index",
  "linespread", "fontsize", "selectfont", "tikzset", "pgfplotsset", "lstset", "captionsetup",
  "cline", "verb",
]);
const HEADINGS = new Set(["part", "chapter", "section", "subsection", "subsubsection", "paragraph", "subparagraph", "title", "frametitle"]);
const MATH_ENVS = new Set([
  "equation", "equation*", "align", "align*", "alignat", "alignat*", "gather", "gather*", "multline", "multline*",
  "flalign", "flalign*", "eqnarray", "eqnarray*", "displaymath", "math",
]);
const SKIP_ENVS = new Set(["verbatim", "verbatim*", "lstlisting", "minted", "tikzpicture", "comment", "filecontents", "filecontents*", "thebibliography"]);

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
const countWords = (s: string) => (s.match(WORD) ?? []).length;

type Bucket = "words" | "headings" | "captions" | "footnotes";

/**
 * Counts words the way a reader sees them: commands, labels, references,
 * maths and code are left out; headings, captions and footnotes are counted
 * separately. Only the body (after \begin{document}) is counted when there is one.
 */
export function wordCount(main: string, files: Map<string, string>): WordCount {
  const pieces = readingOrder(main, files);
  const result: WordCount = {
    words: 0,
    headings: 0,
    captions: 0,
    footnotes: 0,
    inlineMath: 0,
    displayMath: 0,
    files: new Set(pieces.map((p) => p.file)).size,
    bySection: [],
  };
  let joined = "";
  const map: Array<{ at: number; file: string; offset: number }> = [];
  for (const p of pieces) {
    map.push({ at: joined.length, file: p.file, offset: p.offset });
    joined += p.text + "\n";
  }
  let body = joined;
  let bodyStart = 0;
  const begin = joined.indexOf("\\begin{document}");
  if (begin >= 0) {
    bodyStart = begin + "\\begin{document}".length;
    const end = joined.indexOf("\\end{document}", bodyStart);
    body = joined.slice(bodyStart, end < 0 ? undefined : end);
  }

  const lineFor = (pos: number) => {
    const abs = bodyStart + pos;
    let seg = map[0];
    for (const m of map) if (m.at <= abs) seg = m;
    const full = files.get(seg.file) ?? "";
    const local = seg.offset + (abs - seg.at);
    return { file: seg.file, line: full.slice(0, local).split("\n").length };
  };

  let section = { title: "(before the first heading)", file: main, line: 1, words: 0 };
  const add = (bucket: Bucket, n: number) => {
    result[bucket] += n;
    if (bucket === "words") section.words += n;
  };

  const walk = (s: string, bucket: Bucket, base: number) => {
    let i = 0;
    let textStart = 0;
    const flush = (to: number) => {
      if (to > textStart) add(bucket, countWords(s.slice(textStart, to).replace(/[{}~&]/g, " ")));
    };
    while (i < s.length) {
      const ch = s[i];
      if (ch === "$") {
        flush(i);
        const display = s[i + 1] === "$";
        const close = display ? s.indexOf("$$", i + 2) : s.indexOf("$", i + 1);
        if (display) result.displayMath++;
        else result.inlineMath++;
        i = close < 0 ? s.length : close + (display ? 2 : 1);
        textStart = i;
        continue;
      }
      if (ch !== "\\") {
        i++;
        continue;
      }
      flush(i);
      const next = s[i + 1];
      if (next === "[" || next === "(") {
        const close = s.indexOf(next === "[" ? "\\]" : "\\)", i + 2);
        if (next === "[") result.displayMath++;
        else result.inlineMath++;
        i = close < 0 ? s.length : close + 2;
        textStart = i;
        continue;
      }
      const m = /^\\([a-zA-Z@]+)(\*?)/.exec(s.slice(i, i + 40));
      if (!m) {
        i += 2; // \%, \&, \\ and friends
        textStart = i;
        continue;
      }
      const name = m[1];
      let j = i + m[0].length;

      if (name === "begin" || name === "end") {
        const open = s.indexOf("{", j);
        const close = open >= 0 ? s.indexOf("}", open) : -1;
        const env = open >= 0 && close > open ? s.slice(open + 1, close) : "";
        j = close >= 0 ? close + 1 : j;
        if (name === "begin" && (MATH_ENVS.has(env) || SKIP_ENVS.has(env))) {
          const endTag = `\\end{${env}}`;
          const endAt = s.indexOf(endTag, j);
          if (MATH_ENVS.has(env)) result.displayMath++;
          i = endAt < 0 ? s.length : endAt + endTag.length;
          textStart = i;
          continue;
        }
        // Skip the column spec and options of tabular-like environments.
        while (/^\s*[[{]/.test(s.slice(j, j + 20)) && name === "begin" && /tabular|array|minipage|figure|table|subfigure|frame|block|columns|column/.test(env)) {
          const k = s.slice(j).search(/[[{]/) + j;
          const end = s[k] === "{" ? matchBrace(s, k) : s.indexOf("]", k);
          if (end < 0) break;
          j = end + 1;
        }
        i = j;
        textStart = i;
        continue;
      }

      // Optional arguments are settings, not text.
      while (/^\s*\[/.test(s.slice(j, j + 4))) {
        const close = s.indexOf("]", j);
        if (close < 0) break;
        j = close + 1;
      }
      const hasArg = /^\s*\{/.test(s.slice(j, j + 4));
      if (!hasArg) {
        i = j;
        textStart = i;
        continue;
      }
      const open = s.indexOf("{", j);
      const close = matchBrace(s, open);
      if (close < 0) {
        i = s.length;
        textStart = i;
        continue;
      }
      const arg = s.slice(open + 1, close);

      if (HEADINGS.has(name)) {
        const where = lineFor(base + i);
        if (name !== "title" && name !== "frametitle") {
          if (section.words > 0 || result.bySection.length > 0 || section.title !== "(before the first heading)") result.bySection.push(section);
          section = { title: plainTitle(arg) || "(untitled)", file: where.file, line: where.line, words: 0 };
        }
        walk(arg, "headings", base + open + 1);
      } else if (name === "caption" || name === "subcaption") {
        walk(arg, "captions", base + open + 1);
      } else if (name === "footnote" || name === "footnotetext" || name === "thanks") {
        walk(arg, "footnotes", base + open + 1);
      } else if (name === "href" || name === "textcolor" || name === "colorbox") {
        // First argument is a link or colour; the second is text.
        const open2 = s.indexOf("{", close + 1);
        if (open2 >= 0 && /^\s*$/.test(s.slice(close + 1, open2))) {
          const close2 = matchBrace(s, open2);
          if (close2 > 0) {
            walk(s.slice(open2 + 1, close2), bucket, base + open2 + 1);
            i = close2 + 1;
            textStart = i;
            continue;
          }
        }
      } else if (name === "multicolumn" || name === "multirow") {
        // {n}{spec}{text}: count only the last argument.
        let k = close + 1;
        for (let a = 0; a < 2; a++) {
          const o = s.indexOf("{", k);
          if (o < 0) break;
          const c2 = matchBrace(s, o);
          if (c2 < 0) break;
          if (a === 1) walk(s.slice(o + 1, c2), bucket, base + o + 1);
          k = c2 + 1;
        }
        i = k;
        textStart = i;
        continue;
      } else if (!SKIP_ARGS.has(name)) {
        walk(arg, bucket, base + open + 1);
      }
      i = close + 1;
      textStart = i;
    }
    flush(s.length);
  };

  walk(body, "words", 0);
  if (section.words > 0 || result.bySection.length > 0) result.bySection.push(section);
  return result;
}

/** Labels and user-defined commands from every file, for Smart assist. */
export function projectSymbols(files: Map<string, string>) {
  const labels: Label[] = [];
  const commands = new Map<string, UserCommand>();
  const environments = new Set<string>();
  for (const [file, text] of files) {
    if (!/\.(tex|sty|cls|ltx)$/i.test(file)) continue;
    const s = scanFile(file, text);
    labels.push(...s.labels);
    for (const cmd of s.commands) commands.set(cmd.name, cmd);
    for (const env of s.environments) environments.add(env);
  }
  return { labels, commands: [...commands.values()], environments: [...environments] };
}
