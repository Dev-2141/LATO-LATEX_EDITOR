/**
 * Quick text: plain writing in, LaTeX out. Pure function, own code.
 *
 *   blank line           new paragraph
 *   # / ## / ###         \section / \subsection / \subsubsection
 *   - item  or  * item   itemize
 *   1. item or 1) item   enumerate
 *   **bold**             \textbf
 *   *italic* / _italic_  \emph
 *   `code`               \texttt
 *   https://…            \url
 *   "quotes" ' -- ' ...  ``quotes'', ---, \dots{}
 *
 * Everything else LaTeX treats specially (& % $ # _ { } ~ ^ \) is escaped, so
 * the text prints exactly as typed.
 */

const BOLD_OPEN = "\u0002";
const BOLD_CLOSE = "\u0003";
const EM_OPEN = "\u0004";
const EM_CLOSE = "\u0005";
const HOLD = "\u0006";

/** Escapes LaTeX's special characters in ordinary text. */
export function escapeLatex(s: string): string {
  return s
    .replace(/\\/g, "\u0000")
    .replace(/([&%$#_{}])/g, "\\$1")
    .replace(/~/g, "\\textasciitilde{}")
    .replace(/\^/g, "\\textasciicircum{}")
    .replace(/</g, "\\textless{}")
    .replace(/>/g, "\\textgreater{}")
    .replace(/\|/g, "\\textbar{}")
    .replace(/\u0000/g, "\\textbackslash{}");
}

// \url reads its argument verbatim, so % and # stay as typed; braces and
// backslashes (which would end it early) are dropped.
const urlEscape = (u: string) => u.replace(/[\\{}]/g, "");

/** One line or paragraph of running text. */
export function inlineLatex(text: string): string {
  const held: string[] = [];
  const hold = (latex: string) => `${HOLD}${held.push(latex) - 1}${HOLD}`;
  let s = text.replace(/[\u0000-\u0006]/g, "");

  // Code and web addresses are kept exactly as typed.
  s = s.replace(/`([^`\n]+)`/g, (_, code: string) => hold(`\\texttt{${escapeLatex(code)}}`));
  s = s.replace(/\bhttps?:\/\/[^\s<>"]+/g, (url: string) => {
    const trail = /[.,;:!?)\]]+$/.exec(url)?.[0] ?? "";
    return hold(`\\url{${urlEscape(url.slice(0, url.length - trail.length))}}`) + trail;
  });

  // Emphasis markers become placeholders before escaping eats the * and _.
  s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, `${BOLD_OPEN}$1${BOLD_CLOSE}`);
  s = s.replace(/(^|[^\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])/g, `$1${EM_OPEN}$2${EM_CLOSE}`);
  s = s.replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, `$1${EM_OPEN}$2${EM_CLOSE}`);

  s = escapeLatex(s);

  // Typography.
  s = s
    .replace(/“/g, "``")
    .replace(/”/g, "''")
    .replace(/‘/g, "`")
    .replace(/’/g, "'")
    .replace(/(^|[\s([{\u0002\u0004-])"(?=\S)/g, "$1``")
    .replace(/"/g, "''")
    .replace(/(^|[\s([{\u0002\u0004])'(?=\w)/g, "$1`")
    .replace(/\s+(?:--|—|-)\s+/g, "---")
    .replace(/—/g, "---")
    .replace(/–/g, "--")
    .replace(/\.\.\.|…/g, "\\dots{}")
    .replace(/\b(e\.g|i\.e|cf|vs|etc|et al)\.(?= [a-z])/g, "$1.\\")
    .replace(/\b(Fig|Figs|Eq|Eqs|Ref|Refs|Sec|Table|No)\. (?=\d)/g, "$1.~");

  s = s
    .replace(new RegExp(BOLD_OPEN, "g"), "\\textbf{")
    .replace(new RegExp(BOLD_CLOSE, "g"), "}")
    .replace(new RegExp(EM_OPEN, "g"), "\\emph{")
    .replace(new RegExp(EM_CLOSE, "g"), "}");
  return s.replace(new RegExp(`${HOLD}(\\d+)${HOLD}`, "g"), (_, i: string) => held[Number(i)] ?? "");
}

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBER = /^\s*\d{1,3}[.)]\s+(.*)$/;
const HEADING = /^(#{1,3})\s+(.+?)\s*#*\s*$/;
const HEADINGS = ["section", "subsection", "subsubsection"];

type Block = { kind: "para"; lines: string[] } | { kind: "list"; env: "itemize" | "enumerate"; items: string[] } | { kind: "heading"; level: number; text: string };

function blocks(text: string): Block[] {
  const out: Block[] = [];
  let para: string[] = [];
  const endPara = () => {
    if (para.length) out.push({ kind: "para", lines: para });
    para = [];
  };
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.replace(/\s+$/, "");
    const last = out[out.length - 1];
    if (!line.trim()) {
      endPara();
      // A blank line ends a list too.
      out.push({ kind: "para", lines: [] });
      continue;
    }
    const h = HEADING.exec(line);
    const b = BULLET.exec(line);
    const n = NUMBER.exec(line);
    if (h) {
      endPara();
      out.push({ kind: "heading", level: h[1].length - 1, text: h[2] });
    } else if (b || n) {
      endPara();
      const env = b ? "itemize" : "enumerate";
      const item = (b ?? n)![1];
      if (last?.kind === "list" && last.env === env) last.items.push(item);
      else out.push({ kind: "list", env, items: [item] });
    } else if (para.length === 0 && last?.kind === "list" && /^\s+\S/.test(raw)) {
      // An indented line continues the item above it.
      last.items[last.items.length - 1] += ` ${line.trim()}`;
    } else {
      para.push(line.trim());
    }
  }
  endPara();
  return out.filter((b) => b.kind !== "para" || b.lines.length > 0);
}

/** Plain writing to LaTeX source, ready to paste into a document. */
export function plainToLatex(text: string): string {
  const parts = blocks(text.slice(0, 200_000)).map((b) => {
    if (b.kind === "heading") return `\\${HEADINGS[b.level]}{${inlineLatex(b.text)}}`;
    if (b.kind === "list") return [`\\begin{${b.env}}`, ...b.items.map((i) => `  \\item ${inlineLatex(i)}`), `\\end{${b.env}}`].join("\n");
    return b.lines.map(inlineLatex).join("\n");
  });
  return parts.join("\n\n");
}
