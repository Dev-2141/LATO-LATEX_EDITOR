/**
 * Clear errors: turns a raw TeX log into a short list of readable issues
 * that point at a file and line. Pure function, no dependencies.
 */

export type IssueLevel = "error" | "warning" | "info";

export type TexIssue = {
  level: IssueLevel;
  message: string;
  file?: string;
  line?: number;
  hint?: string;
};

const SOURCE_EXT = "(?:tex|sty|cls|bib|bbl|ltx|def|clo|cfg|fd)";
const FILE_LINE_ERROR = new RegExp(`^(?:\\./)?([^\\s:][^:]*?\\.${SOURCE_EXT}):(\\d+): (.*)$`);
const BANG_ERROR = /^! (.*)$/;
const CONTEXT_LINE = /^l\.(\d+)\s/;
const WARNING = /^(?:LaTeX|(?:Package|Class) ([A-Za-z0-9@_-]+)) Warning: (.*)$/;
const BADBOX = /^((?:Over|Under)full \\[hv]box .*?)(?: in paragraph)? at lines? (\d+)(?:--\d+)?/;
const BADBOX_ALIGN = /^((?:Over|Under)full \\[hv]box .*?) in alignment at lines (\d+)--\d+/;
const INPUT_LINE = /on input line (\d+)/;

type Rule = { test: RegExp; message?: string; hint: string };

const RULES: Rule[] = [
  {
    test: /Undefined control sequence/,
    hint: "A command here isn't defined. Check its spelling, or load the package that provides it with \\usepackage.",
  },
  { test: /Missing \$ inserted/, hint: "Maths symbols such as _ ^ or \\alpha must be inside $ … $ or a maths environment." },
  {
    test: /File `([^']+)' not found/,
    hint: "That file isn't available. Check the name. Only packages included in TeX Live can be used.",
  },
  { test: /Environment (\S+) undefined/, hint: "This environment isn't defined. Check its spelling, or load the package that provides it." },
  { test: /Missing \\begin\{document\}/, hint: "Something is written before \\begin{document}. Only settings and \\usepackage lines belong there." },
  {
    test: /Runaway argument|File ended while scanning|Paragraph ended before/,
    hint: "A { or } is probably missing, so a command's argument never closes.",
  },
  { test: /\\begin\{([^}]+)\} on input line \d+ ended by \\end\{([^}]+)\}/, hint: "Environments are closed in the wrong order, or one \\end is missing." },
  { test: /Too many \}'s|Extra \}, or forgotten/, hint: "There's an extra } here, or a { is missing earlier." },
  { test: /Missing \} inserted/, hint: "A } is missing, often inside maths or a command argument." },
  { test: /Extra alignment tab/, hint: "A table row has more & separators than the table has columns." },
  { test: /Illegal unit of measure/, hint: "A length needs a unit, such as 2cm, 10pt or 0.5\\textwidth." },
  { test: /Display math should end with \$\$|Bad math environment delimiter/, hint: "A maths block is opened and closed with different delimiters." },
  { test: /Double superscript|Double subscript/, hint: "Use braces to group: x^{a^b} or x_{i,j}." },
  { test: /There's no line here to end/, hint: "\\\\ (line break) is used where no line is being written, for example right after a blank line." },
  { test: /Citation `([^']+)'.*undefined/, hint: "That citation key isn't in your bibliography yet, or the bibliography needs another build." },
  { test: /Reference `([^']+)'.*undefined/, hint: "No \\label with that name exists, or the document needs another build." },
  { test: /Label\(s\) may have changed/, hint: "Build once more to update cross-references." },
  { test: /There were undefined references/, hint: "Some \\ref or \\cite targets are missing." },
  { test: /Font shape .* undefined/, hint: "That font style isn't available; a substitute was used." },
  { test: /Emergency stop|Fatal error occurred/, hint: "The build stopped at the first serious error. Fix the errors above and build again." },
  { test: /TeX capacity exceeded/, hint: "Usually caused by a command that calls itself forever, or a runaway loop." },
  { test: /Not allowed in LR mode|Command \\item invalid/, hint: "\\item is only allowed inside itemize, enumerate or description." },
  { test: /I can't write on file|Not writing to .* \(openout_any = p\)/, hint: "Writing files outside the project is blocked for safety." },
  { test: /\(openin_any = p\)|not reading from/i, hint: "Reading files outside the project is blocked for safety." },
];

function hintFor(message: string): string | undefined {
  return RULES.find((r) => r.test.test(message))?.hint;
}

/** TeX wraps log lines at 79 characters unless max_print_line is raised; Forge raises it. */
function unwrap(log: string): string[] {
  return log.replace(/\r\n?/g, "\n").split("\n");
}

export function parseTexLog(log: string, mainFile = "main.tex", limit = 200): TexIssue[] {
  const lines = unwrap(log);
  const issues: TexIssue[] = [];
  const seen = new Set<string>();

  const push = (issue: TexIssue) => {
    const key = `${issue.level}|${issue.file ?? ""}|${issue.line ?? ""}|${issue.message}`;
    if (seen.has(key) || issues.length >= limit) return;
    seen.add(key);
    issues.push(issue);
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];

    // 1. file:line: error   (from -file-line-error)
    const fle = FILE_LINE_ERROR.exec(raw);
    if (fle) {
      const [, file, lineNo, rest] = fle;
      const message = rest.replace(/^LaTeX Error: /, "").replace(/^Package (\S+) Error: /, "$1: ").trim();
      push({ level: "error", file: normalise(file), line: Number(lineNo), message, hint: hintFor(message) });
      continue;
    }

    // 2. "! message" followed later by "l.<n> ..."
    const bang = BANG_ERROR.exec(raw);
    if (bang) {
      let message = bang[1].replace(/^LaTeX Error: /, "").trim();
      let lineNo: number | undefined;
      for (let j = i + 1; j < Math.min(lines.length, i + 25); j++) {
        const ctx = CONTEXT_LINE.exec(lines[j]);
        if (ctx) {
          lineNo = Number(ctx[1]);
          break;
        }
      }
      if (/^==> Fatal error occurred/.test(message)) message = "The build stopped because of an earlier error.";
      push({ level: "error", file: lineNo ? mainFile : undefined, line: lineNo, message, hint: hintFor(message) });
      continue;
    }

    // 3. LaTeX / Package / Class warnings, possibly continued on following lines
    const warn = WARNING.exec(raw);
    if (warn) {
      const pkg = warn[1];
      let message = warn[2].trim();
      for (let j = i + 1; j < lines.length && j < i + 6; j++) {
        const next = lines[j];
        if (pkg && next.startsWith(`(${pkg})`)) message += " " + next.slice(pkg.length + 2).trim();
        else if (!pkg && /^\s{2,}\S/.test(next)) message += " " + next.trim();
        else break;
      }
      message = message.replace(/\s+/g, " ").replace(/\.$/, "");
      const lm = INPUT_LINE.exec(message);
      push({
        level: "warning",
        file: lm ? mainFile : undefined,
        line: lm ? Number(lm[1]) : undefined,
        message: pkg ? `${pkg}: ${message}` : message,
        hint: hintFor(message),
      });
      continue;
    }

    // 4. Overfull / Underfull boxes (layout notices)
    const box = BADBOX_ALIGN.exec(raw) ?? BADBOX.exec(raw);
    if (box) {
      const kind = box[1].startsWith("Overfull") ? "Text sticks out past the margin" : "A line or page is too loose";
      push({
        level: "info",
        file: mainFile,
        line: Number(box[2]),
        message: `${kind} (${box[1].replace(/\s+/g, " ")})`,
        hint: box[1].startsWith("Overfull")
          ? "Usually a long word, URL or wide table. Allow a line break or shrink the item."
          : undefined,
      });
    }
  }

  const order: Record<IssueLevel, number> = { error: 0, warning: 1, info: 2 };
  return issues.sort((a, b) => order[a.level] - order[b.level] || (a.line ?? 0) - (b.line ?? 0));
}

function normalise(file: string) {
  return file.replace(/^\.\//, "");
}

export function summarise(issues: TexIssue[]) {
  return {
    errors: issues.filter((i) => i.level === "error").length,
    warnings: issues.filter((i) => i.level === "warning").length,
    info: issues.filter((i) => i.level === "info").length,
  };
}
