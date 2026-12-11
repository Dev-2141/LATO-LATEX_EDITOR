"use client";

// Visual mode (beta): the same LaTeX source, shown more like the page.
// Headings look like headings, \textbf is bold, list items get bullets or
// numbers, the preamble folds away, and labels, references and maths become
// quiet chips. Nothing is converted: the text stays LaTeX, so Pair-write,
// Redline, history and builds work exactly as before. Wherever the cursor or
// selection touches a piece, that piece shows its raw source for editing.

import { Prec, RangeSetBuilder, StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";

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
    if (ch === "\n" && depth > 0 && text[i + 1] === "\n") return -1; // stop at a blank line
  }
  return -1;
}

/** True when any cursor or selection touches [from, to]. */
function touched(state: EditorState, from: number, to: number) {
  for (const r of state.selection.ranges) if (r.from <= to && r.to >= from) return true;
  return false;
}

class TextWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly cls: string,
  ) {
    super();
  }
  eq(other: TextWidget) {
    return other.text === this.text && other.cls === this.cls;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = this.cls;
    span.textContent = this.text;
    return span;
  }
  ignoreEvent() {
    return false;
  }
}

class PreambleWidget extends WidgetType {
  constructor(readonly lines: number) {
    super();
  }
  eq(other: PreambleWidget) {
    return other.lines === this.lines;
  }
  toDOM() {
    const div = document.createElement("div");
    div.className = "cm-v-preamble";
    div.textContent = `Preamble · ${this.lines} lines of settings and packages · click to edit`;
    return div;
  }
  ignoreEvent() {
    return false;
  }
}

// --- The preamble fold (a block widget, so it lives in a state field) ------

function preambleDeco(state: EditorState): DecorationSet {
  const text = state.doc.sliceString(0, Math.min(state.doc.length, 200_000));
  const at = text.indexOf("\\begin{document}");
  if (at < 0) return Decoration.none;
  const end = state.doc.lineAt(at).to;
  const lines = state.doc.lineAt(at).number;
  if (lines < 3 || touched(state, 0, end)) return Decoration.none;
  return Decoration.set([Decoration.replace({ widget: new PreambleWidget(lines - 1), block: true }).range(0, end)]);
}

const preambleField = StateField.define<DecorationSet>({
  create: preambleDeco,
  update(deco, tr) {
    return tr.docChanged || tr.selection ? preambleDeco(tr.state) : deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// Clicking the folded preamble puts the cursor in it, which unfolds it.
const preambleClick = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (!(e.target as HTMLElement).closest?.(".cm-v-preamble")) return false;
    e.preventDefault();
    view.dispatch({ selection: { anchor: 0 } });
    view.focus();
    return true;
  },
});

// --- Inline pieces (a view plugin, only for what is on screen) -------------

const HEADING = /\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\s*(?:\[[^\]\n]*\])?\s*\{/g;
const STYLE = /\\(textbf|textit|emph|underline|texttt|textsc|textsf)\s*\{/g;
const CHIP = /\\(label|ref|eqref|pageref|autoref|cref|Cref|nameref|cite|citep|citet|parencite|textcite|autocite)\*?(?:\[[^\]\n]*\]){0,2}\{[^{}\n]*\}/g;
const MATH = /(?<!\\)\$(?:\\\$|[^$\n])+?(?<!\\)\$/g;
const COMMENT = /(^|[^\\])(%.*)$/gm;
const ESCAPE = /\\([%&$#_{}])/g;
const ENV_LINE = /^\s*\\(begin|end)\{([a-zA-Z*]+)\}/;
const LIST_TOKENS = /\\begin\{(itemize|enumerate|description)\}|\\end\{(itemize|enumerate|description)\}|\\item\b/g;

const STYLE_CLASS: Record<string, string> = {
  textbf: "cm-v-bold",
  textit: "cm-v-italic",
  emph: "cm-v-italic",
  underline: "cm-v-underline",
  texttt: "cm-v-mono",
  textsc: "cm-v-smallcaps",
  textsf: "cm-v-sans",
};

const hide = Decoration.replace({});

/** Bullet or number for each \item, from a pass over the text before it. */
function itemLabels(doc: string, upTo: number): Map<number, string> {
  const stack: Array<{ kind: string; n: number }> = [];
  const labels = new Map<number, string>();
  LIST_TOKENS.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LIST_TOKENS.exec(doc)) && m.index < upTo) {
    if (m[1]) stack.push({ kind: m[1], n: 0 });
    else if (m[2]) stack.pop();
    else {
      const top = stack.at(-1);
      if (!top) continue;
      top.n++;
      labels.set(m.index, top.kind === "enumerate" ? `${top.n}.` : top.kind === "description" ? "–" : stack.length > 1 ? "◦" : "•");
    }
  }
  return labels;
}

function build(view: EditorView): DecorationSet {
  const { state } = view;
  const ranges: Range<Decoration>[] = [];
  const doc = state.doc;
  const full = doc.length <= 2_000_000 ? doc.toString() : null;
  const lastVisible = view.visibleRanges.at(-1)?.to ?? 0;
  const items = full ? itemLabels(full, lastVisible) : new Map<number, string>();

  for (const vr of view.visibleRanges) {
    const from = doc.lineAt(vr.from).from;
    const to = doc.lineAt(vr.to).to;
    const text = doc.sliceString(from, to);
    const used: Array<[number, number]> = []; // replaced spans, so they never overlap
    const free = (a: number, b: number) => used.every(([x, y]) => b <= x || a >= y);
    const take = (a: number, b: number) => used.push([a, b]);

    // Comments first: nothing inside them is formatted.
    for (const m of text.matchAll(COMMENT)) {
      const a = from + m.index + m[1].length;
      const b = from + m.index + m[0].length;
      ranges.push(Decoration.mark({ class: "cm-v-comment" }).range(a, b));
      take(a, b);
    }

    // Environment lines (\begin{itemize} …) are quiet.
    for (let pos = from; pos <= to; ) {
      const line = doc.lineAt(pos);
      const m = ENV_LINE.exec(line.text);
      if (m && m[2] !== "document" && !touched(state, line.from, line.to)) {
        ranges.push(Decoration.line({ class: "cm-v-envline" }).range(line.from));
      }
      pos = line.to + 1;
    }

    for (const m of text.matchAll(HEADING)) {
      const start = from + m.index;
      const open = start + m[0].length - 1;
      const close = matchBrace(text, open - from);
      if (close < 0) continue;
      const end = from + close;
      if (!free(start, end + 1) || touched(state, start, end + 1)) continue;
      const level = ["part", "chapter", "section", "subsection", "subsubsection", "paragraph"].indexOf(m[1]);
      ranges.push(hide.range(start, open + 1));
      ranges.push(Decoration.mark({ class: `cm-v-h cm-v-h${level}` }).range(open + 1, end));
      ranges.push(hide.range(end, end + 1));
      take(start, open + 1);
      take(end, end + 1);
    }

    for (const m of text.matchAll(STYLE)) {
      const start = from + m.index;
      const open = start + m[0].length - 1;
      const close = matchBrace(text, open - from);
      if (close < 0) continue;
      const end = from + close;
      if (end === open + 1 || !free(start, open + 1) || !free(end, end + 1) || touched(state, start, end + 1)) continue;
      ranges.push(hide.range(start, open + 1));
      ranges.push(Decoration.mark({ class: STYLE_CLASS[m[1]] }).range(open + 1, end));
      ranges.push(hide.range(end, end + 1));
      take(start, open + 1);
      take(end, end + 1);
    }

    for (const m of text.matchAll(CHIP)) {
      const a = from + m.index;
      const b = a + m[0].length;
      if (!free(a, b) || touched(state, a, b)) continue;
      ranges.push(Decoration.mark({ class: m[1] === "label" ? "cm-v-chip cm-v-label" : "cm-v-chip" }).range(a, b));
    }

    for (const m of text.matchAll(MATH)) {
      const a = from + m.index;
      const b = a + m[0].length;
      if (!free(a, b) || touched(state, a, b)) continue;
      ranges.push(hide.range(a, a + 1));
      ranges.push(Decoration.mark({ class: "cm-v-math" }).range(a + 1, b - 1));
      ranges.push(hide.range(b - 1, b));
      take(a, a + 1);
      take(b - 1, b);
    }

    for (const m of text.matchAll(ESCAPE)) {
      const a = from + m.index;
      if (!free(a, a + 2) || touched(state, a, a + 2)) continue;
      ranges.push(hide.range(a, a + 1));
      take(a, a + 1);
    }

    for (const [at, label] of items) {
      if (at < from || at > to) continue;
      const end = at + "\\item".length;
      if (!free(at, end) || touched(state, at, end)) continue;
      ranges.push(Decoration.replace({ widget: new TextWidget(label, "cm-v-bullet") }).range(at, end));
      take(at, end);
    }
  }

  // RangeSetBuilder needs them in order (line decorations first at a position).
  ranges.sort((x, y) => x.from - y.from || (x.value.startSide ?? 0) - (y.value.startSide ?? 0));
  const builder = new RangeSetBuilder<Decoration>();
  for (const r of ranges) builder.add(r.from, r.to, r.value);
  return builder.finish();
}

const inlinePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.selectionSet) this.decorations = build(u.view);
    }
  },
  { decorations: (p) => p.decorations },
);

const visualTheme = EditorView.theme({
  ".cm-scroller": { fontFamily: "Georgia, 'Times New Roman', serif" },
  ".cm-content": { fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "16px", lineHeight: "1.7", maxWidth: "46rem" },
  ".cm-v-h": { fontWeight: "650", color: "#0c0c1e" },
  ".cm-v-h0": { fontSize: "1.9em" },
  ".cm-v-h1": { fontSize: "1.65em" },
  ".cm-v-h2": { fontSize: "1.35em" },
  ".cm-v-h3": { fontSize: "1.15em" },
  ".cm-v-h4, .cm-v-h5": { fontSize: "1em", fontStyle: "italic" },
  ".cm-v-bold": { fontWeight: "700" },
  ".cm-v-italic": { fontStyle: "italic" },
  ".cm-v-underline": { textDecoration: "underline" },
  ".cm-v-mono": { fontFamily: "ui-monospace, monospace", fontSize: "0.9em" },
  ".cm-v-smallcaps": { fontVariant: "small-caps" },
  ".cm-v-sans": { fontFamily: "Inter, system-ui, sans-serif" },
  ".cm-v-chip": {
    fontFamily: "Inter, system-ui, sans-serif",
    fontSize: "0.72em",
    padding: "1px 6px",
    borderRadius: "999px",
    backgroundColor: "rgb(27 46 60 / 0.08)",
    color: "#1b2e3c",
  },
  ".cm-v-label": { backgroundColor: "rgb(75 0 0 / 0.07)", color: "#4b0000" },
  ".cm-v-math": { fontFamily: "ui-monospace, monospace", fontSize: "0.88em", backgroundColor: "rgb(27 46 60 / 0.06)", borderRadius: "4px", padding: "0 3px" },
  ".cm-v-comment": { color: "#9b8d8b", fontStyle: "italic", fontSize: "0.85em" },
  ".cm-v-envline": { fontFamily: "ui-monospace, monospace", fontSize: "0.75em", color: "#8a7d7b" },
  ".cm-v-bullet": { color: "#4b0000", fontWeight: "700", paddingRight: "4px" },
  ".cm-v-preamble": {
    fontFamily: "Inter, system-ui, sans-serif",
    fontSize: "12px",
    color: "#5d5150",
    backgroundColor: "rgb(27 46 60 / 0.05)",
    border: "1px dashed rgb(27 46 60 / 0.25)",
    borderRadius: "8px",
    padding: "6px 10px",
    margin: "4px 0 10px",
    cursor: "pointer",
  },
});

export function visualMode(): Extension {
  return [preambleField, preambleClick, inlinePlugin, Prec.highest(visualTheme)];
}
