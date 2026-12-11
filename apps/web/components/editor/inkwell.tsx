"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { EditorState, StateEffect, StateField, RangeSetBuilder, type Extension } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  type DecorationSet,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import {
  HighlightStyle,
  StreamLanguage,
  bracketMatching,
  foldGutter,
  foldKeymap,
  foldService,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { tags as t } from "@lezer/highlight";

export type InkwellHandle = {
  getText(): string;
  setText(text: string): void;
  jumpTo(line: number): void;
  focus(): void;
};

export type LineMark = { line: number; level: "error" | "warning" | "info" };

type Props = {
  initialText: string;
  nonce?: string;
  readOnly?: boolean;
  marks: LineMark[];
  onChange(text: string): void;
  onSave(): void;
  onBuild(): void;
};

// --- Folding for \begin{x} … \end{x} -----------------------------------------

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const latexFolding = foldService.of((state, lineStart) => {
  const line = state.doc.lineAt(lineStart);
  const open = /\\begin\{([^}]+)\}/.exec(line.text);
  if (!open || /^\s*%/.test(line.text)) return null;
  const re = new RegExp(`\\\\(begin|end)\\{${escapeRe(open[1])}\\}`, "g");
  let depth = 0;
  const last = Math.min(state.doc.lines, line.number + 5000);
  for (let n = line.number; n <= last; n++) {
    const text = state.doc.line(n).text;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      if (n === line.number && m.index < open.index) continue;
      depth += m[1] === "begin" ? 1 : -1;
      if (depth === 0) {
        if (n === line.number) return null;
        return { from: line.to, to: state.doc.line(n).from + m.index };
      }
    }
  }
  return null;
});

// --- Error / warning line highlights -----------------------------------------

const setMarks = StateEffect.define<LineMark[]>();

const marksField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setMarks)) {
        const builder = new RangeSetBuilder<Decoration>();
        const sorted = [...e.value]
          .filter((m) => m.line >= 1 && m.line <= tr.state.doc.lines && m.level !== "info")
          .sort((a, b) => a.line - b.line);
        let prev = -1;
        for (const m of sorted) {
          if (m.line === prev) continue;
          prev = m.line;
          const from = tr.state.doc.line(m.line).from;
          builder.add(from, from, Decoration.line({ class: `cm-mark-${m.level}` }));
        }
        deco = builder.finish();
      }
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// --- Look and feel: LATO palette, calm contrast ------------------------------

const inkTheme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "14.5px",
    color: "#1b2e3c",
    backgroundColor: "transparent",
  },
  ".cm-scroller": {
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    lineHeight: "1.65",
  },
  ".cm-content": { padding: "18px 0", caretColor: "#4b0000" },
  ".cm-line": { padding: "0 18px 0 10px" },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "#9a8a88",
    border: "none",
    paddingLeft: "8px",
  },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "#4b0000" },
  ".cm-activeLine": { backgroundColor: "rgb(236 210 208 / 0.35)" },
  "&.cm-focused .cm-cursor": { borderLeftColor: "#4b0000", borderLeftWidth: "2px" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "rgb(27 46 60 / 0.16) !important",
  },
  ".cm-matchingBracket": { backgroundColor: "rgb(75 0 0 / 0.12)", outline: "1px solid rgb(75 0 0 / 0.35)" },
  ".cm-searchMatch": { backgroundColor: "rgb(255 213 128 / 0.55)" },
  ".cm-searchMatch-selected": { backgroundColor: "rgb(255 180 80 / 0.8)" },
  ".cm-selectionMatch": { backgroundColor: "rgb(27 46 60 / 0.08)" },
  ".cm-foldPlaceholder": { backgroundColor: "#ecd2d0", border: "none", color: "#4b0000", padding: "0 6px" },
  ".cm-mark-error": { backgroundColor: "rgb(180 35 24 / 0.10)", boxShadow: "inset 3px 0 0 #b42318" },
  ".cm-mark-warning": { backgroundColor: "rgb(196 140 20 / 0.10)", boxShadow: "inset 3px 0 0 #c48c14" },
  ".cm-panels": { backgroundColor: "#fdf8f7", color: "#1b2e3c", borderColor: "#e6d0ce" },
  ".cm-panels input, .cm-panels button": { fontFamily: "inherit", fontSize: "13px" },
  ".cm-textfield": { border: "1px solid #cfb5b2", borderRadius: "6px", padding: "2px 6px", backgroundColor: "#fff" },
  ".cm-button": {
    backgroundImage: "none",
    backgroundColor: "#f3e3e2",
    border: "1px solid #cfb5b2",
    borderRadius: "6px",
  },
});

const inkHighlight = HighlightStyle.define([
  { tag: [t.tagName, t.function(t.variableName)], color: "#6e1414", fontWeight: "600" },
  { tag: t.keyword, color: "#1b2e3c", fontWeight: "600" },
  { tag: [t.atom, t.bool, t.special(t.variableName)], color: "#2f5d7c" },
  { tag: [t.number], color: "#7a4a12" },
  { tag: [t.string, t.special(t.string)], color: "#2f6b4f" },
  { tag: t.comment, color: "#8b8f99", fontStyle: "italic" },
  { tag: [t.bracket, t.brace, t.squareBracket], color: "#4b5a67" },
  { tag: t.variableName, color: "#2f5d7c" },
  { tag: t.meta, color: "#6e1414" },
  { tag: t.invalid, color: "#b42318", textDecoration: "underline wavy" },
]);

// ----------------------------------------------------------------------------

export const Inkwell = forwardRef<InkwellHandle, Props>(function Inkwell(props, ref) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const callbacks = useRef(props);
  callbacks.current = props;

  useEffect(() => {
    if (!host.current) return;
    const extensions: Extension[] = [
      props.nonce ? EditorView.cspNonce.of(props.nonce) : [],
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      foldGutter({ openText: "▾", closedText: "▸" }),
      latexFolding,
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      StreamLanguage.define(stex),
      syntaxHighlighting(inkHighlight),
      bracketMatching(),
      closeBrackets(),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      search({ top: true }),
      EditorView.lineWrapping,
      marksField,
      inkTheme,
      EditorState.readOnly.of(Boolean(props.readOnly)),
      keymap.of([
        { key: "Mod-s", preventDefault: true, run: () => (callbacks.current.onSave(), true) },
        { key: "Mod-Enter", preventDefault: true, run: () => (callbacks.current.onBuild(), true) },
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        indentWithTab,
      ]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) callbacks.current.onChange(u.state.doc.toString());
      }),
      EditorView.contentAttributes.of({ "aria-label": "LaTeX source", spellcheck: "false" }),
    ];
    const v = new EditorView({
      parent: host.current,
      state: EditorState.create({ doc: props.initialText, extensions }),
    });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
    };
    // The editor is created once; later prop changes go through the handle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    view.current?.dispatch({ effects: setMarks.of(props.marks) });
  }, [props.marks]);

  useImperativeHandle(ref, () => ({
    getText: () => view.current?.state.doc.toString() ?? "",
    setText(text: string) {
      const v = view.current;
      if (!v) return;
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
    },
    jumpTo(line: number) {
      const v = view.current;
      if (!v) return;
      const n = Math.max(1, Math.min(line, v.state.doc.lines));
      const pos = v.state.doc.line(n).from;
      v.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
      v.focus();
    },
    focus: () => view.current?.focus(),
  }));

  return <div ref={host} className="h-full min-h-0 overflow-hidden" />;
});
