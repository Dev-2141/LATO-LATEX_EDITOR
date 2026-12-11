"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { Compartment, EditorState, StateEffect, StateField, RangeSetBuilder, type Extension } from "@codemirror/state";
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
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  snippet,
  snippetCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { COMMANDS, ENVIRONMENTS } from "@/lib/tex/catalog";
import type { Speller } from "@/lib/spell/client";
import { respell, spellcheck, type SpellMenu } from "./spell-extension";
import { visualMode } from "./visual-mode";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { tags as t } from "@lezer/highlight";
import { draftField, markClicks, marksField, redline, setDraft, setMarks, suggestModeEffect, type Draft, type Mark } from "./live-extensions";

export type InkwellHandle = {
  /**
   * Shows a document. Each document keeps its own undo history and scroll.
   * `live` binds it to a shared Pair-write document instead of local history.
   */
  open(docId: string, text: string, live?: Extension): void;
  /** Forgets a document's editor state (after a rename, delete or reload). */
  forget(docId: string): void;
  getText(): string;
  setText(text: string): void;
  jumpTo(line: number): void;
  focus(): void;
  /** Highlights notes and suggestions in the open document. */
  setMarks(marks: Mark[]): void;
  setSuggestMode(on: boolean): void;
  /** Ends the suggestion being typed (it is already saved). */
  clearDraft(): void;
  selection(): { from: number; to: number; text: string; line: number } | null;
  /** Replaces a range directly (accepting a suggestion), even in suggest mode. */
  replaceRange(from: number, to: number, insert: string): void;
  lineAt(pos: number): number;
  textBetween(from: number, to: number): string;
  length(): number;
  scrollTo(pos: number): void;
  /** Checks spelling again (after a language change or a new word). */
  respell(): void;
  /** Replaces a word as if typed, so Redline turns it into a suggestion when on. */
  typeOver(from: number, to: number, text: string): void;
  /** Visual mode (beta): the source shown more like the page. */
  setVisual(on: boolean): void;
};

/** What the editor can suggest inside \cite{…}, \input{…} and friends. */
export type CompletionData = {
  citeKeys: { key: string; detail?: string }[];
  texFiles: string[];
  imageFiles: string[];
  bibFiles: string[];
  /** \label{…} names in the project, for \ref and friends. */
  labels?: { name: string; detail?: string }[];
  /** Commands and environments the project defines itself. */
  userCommands?: { name: string; args: number }[];
  userEnvironments?: string[];
};

export type LineMark = { line: number; level: "error" | "warning" | "info" };

type Props = {
  nonce?: string;
  readOnly?: boolean;
  marks: LineMark[];
  completions: CompletionData;
  onChange(text: string): void;
  onSave(): void;
  onBuild(): void;
  onDraft?(draft: Draft | null): void;
  onMarkClick?(id: string): void;
  onComment?(): void;
  /** Jump-link: show the cursor's place in the PDF. */
  onLocate?(): void;
  /** The cursor moved to another line. */
  onCursor?(line: number): void;
  /** The spell checker to use, or null when spelling is off. */
  getSpeller?(): Speller | null;
  onSpellMenu?(menu: SpellMenu): void;
};

// --- Smart assist: commands, environments, labels, citations, files ---------

const CITE = /\\(?:[a-zA-Z]*cite[a-zA-Z]*|nocite)\*?(?:\[[^\]]*\]){0,2}\{([^{}]*)$/;
const REF = /\\(?:ref|eqref|pageref|autoref|cref|Cref|crefrange|nameref|vref|labelcref|subref)\*?\{([^{}]*)$/;
const INPUT = /\\(input|include|subfile|includeonly)\{([^{}]*)$/;
const GRAPHIC = /\\includegraphics\*?(?:\[[^\]]*\])?\{([^{}]*)$/;
const BIB = /\\(?:bibliography|addbibresource)(?:\[[^\]]*\])?\{([^{}]*)$/;
const BEGIN = /\\begin\{([a-zA-Z*]*)$/;
const END = /\\end\{([a-zA-Z*]*)$/;
const COMMAND = /\\([a-zA-Z@]*)$/;

// Built once: the catalog never changes.
const commandOptions: Completion[] = COMMANDS.map((cmd) =>
  cmd.snippet
    ? // A final empty field: Tab after the last argument jumps past the closing brace.
      snippetCompletion(cmd.snippet.includes("${") ? `${cmd.snippet}\${}` : cmd.snippet, { label: `\\${cmd.name}`, detail: cmd.detail, type: "function" })
    : { label: `\\${cmd.name}`, detail: cmd.detail, type: "keyword" },
);

/** Inserts a whole environment, replacing a "}" that closeBrackets typed. */
function envCompletion(name: string, detail: string, body?: string, args?: string, boost = 0): Completion {
  return {
    label: name,
    detail,
    type: "type",
    boost,
    apply: (view, completion, from, to) => {
      const after = view.state.sliceDoc(to, to + 1);
      const end = after === "}" ? to + 1 : to;
      const template = `${name}}${args ?? ""}\n${body ?? "\t${}"}\n\\end{${name}}\${}`;
      snippet(template)(view, completion, from, end);
    },
  };
}

/** The innermost \begin{…} before `pos` that has no \end yet. */
function openEnvironment(text: string): string | null {
  const stack: string[] = [];
  for (const m of text.matchAll(/\\(begin|end)\{([^{}]+)\}/g)) {
    if (m[1] === "begin") stack.push(m[2]);
    else {
      const i = stack.lastIndexOf(m[2]);
      if (i >= 0) stack.length = i;
    }
  }
  return stack.at(-1) ?? null;
}

/** Project labels plus any just typed in this file (the project index lags a moment). */
function labelOptions(known: { name: string; detail?: string }[], text: string): Completion[] {
  const seen = new Set(known.map((l) => l.name));
  const fresh: Completion[] = [];
  for (const m of text.matchAll(/\\label\s*\{([^{}\s]+)\}/g)) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    fresh.push({ label: m[1], detail: "this file", type: "variable" });
  }
  return [...known.map((l) => ({ label: l.name, detail: l.detail, type: "variable" })), ...fresh];
}

function makeCompletionSource(data: () => CompletionData) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const line = ctx.state.doc.lineAt(ctx.pos);
    const before = line.text.slice(Math.max(0, ctx.pos - line.from - 300), ctx.pos - line.from);
    // Nothing to suggest inside a comment.
    if (/(^|[^\\])%/.test(before)) return null;
    const d = data();

    let m = CITE.exec(before);
    if (m) {
      // Only the key after the last comma is being typed.
      const typed = m[1].slice(m[1].lastIndexOf(",") + 1).trimStart();
      return {
        from: ctx.pos - typed.length,
        options: d.citeKeys.map((c) => ({ label: c.key, detail: c.detail, type: "constant" })),
        validFor: /^[^,}\s]*$/,
      };
    }
    m = REF.exec(before);
    if (m) {
      const typed = m[1].slice(m[1].lastIndexOf(",") + 1).trimStart();
      return {
        from: ctx.pos - typed.length,
        options: labelOptions(d.labels ?? [], ctx.state.doc.toString()),
        validFor: /^[^,}\s]*$/,
      };
    }
    m = INPUT.exec(before);
    if (m) {
      const stripTex = m[1] !== "input";
      return {
        from: ctx.pos - m[2].length,
        options: d.texFiles.map((p) => ({ label: stripTex ? p.replace(/\.tex$/, "") : p, type: "text" })),
        validFor: /^[^}]*$/,
      };
    }
    m = GRAPHIC.exec(before);
    if (m) {
      return { from: ctx.pos - m[1].length, options: d.imageFiles.map((p) => ({ label: p, type: "text" })), validFor: /^[^}]*$/ };
    }
    m = BIB.exec(before);
    if (m) {
      const typed = m[1].slice(m[1].lastIndexOf(",") + 1);
      return {
        from: ctx.pos - typed.length,
        options: d.bibFiles.map((p) => ({ label: p, type: "text" })),
        validFor: /^[^,}]*$/,
      };
    }
    m = BEGIN.exec(before);
    if (m) {
      const known = new Set(ENVIRONMENTS.map((e) => e.name));
      const options = [
        ...ENVIRONMENTS.map((e) => envCompletion(e.name, e.detail, e.body, e.args)),
        ...(d.userEnvironments ?? []).filter((n) => !known.has(n)).map((n) => envCompletion(n, "defined in this project")),
      ];
      return { from: ctx.pos - m[1].length, options, validFor: /^[a-zA-Z*]*$/ };
    }
    m = END.exec(before);
    if (m) {
      const open = openEnvironment(ctx.state.sliceDoc(Math.max(0, ctx.pos - 20000), ctx.pos - m[0].length));
      const names = new Set<string>(open ? [open] : []);
      for (const e of ENVIRONMENTS) names.add(e.name);
      return {
        from: ctx.pos - m[1].length,
        options: [...names].map((n) => ({ label: n, type: "type", boost: n === open ? 99 : 0, detail: n === open ? "closes the open environment" : undefined })),
        validFor: /^[a-zA-Z*]*$/,
      };
    }
    m = COMMAND.exec(before);
    if (m && (m[1].length > 0 || ctx.explicit)) {
      const builtIn = new Set(COMMANDS.map((c) => c.name));
      const own = (d.userCommands ?? [])
        .filter((c) => !builtIn.has(c.name))
        .map((c) =>
          c.args > 0
            ? snippetCompletion(`\\${c.name}${Array.from({ length: Math.min(c.args, 9) }, () => "{${}}").join("")}\${}`, {
                label: `\\${c.name}`,
                detail: "defined in this project",
                type: "function",
                boost: 1,
              })
            : { label: `\\${c.name}`, detail: "defined in this project", type: "keyword", boost: 1 },
        );
      return { from: ctx.pos - m[0].length, options: [...own, ...commandOptions], validFor: /^\\[a-zA-Z@]*$/ };
    }
    return null;
  };
}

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

const setLineMarks = StateEffect.define<LineMark[]>();

const lineMarksField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setLineMarks)) {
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

// --- Jump-link: briefly highlight the line a PDF click led to ---------------

const setFlash = StateEffect.define<number | null>();
const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setFlash)) {
        deco =
          e.value === null
            ? Decoration.none
            : Decoration.set([Decoration.line({ class: "cm-jump-flash" }).range(tr.state.doc.line(e.value).from)]);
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
  ".cm-misspelt": {
    textDecoration: "underline wavy rgb(180 35 24 / 0.75)",
    textDecorationSkipInk: "none",
    textUnderlineOffset: "3px",
  },
  ".cm-jump-flash": { backgroundColor: "rgb(75 0 0 / 0.12)", transition: "background-color 0.6s" },
  ".cm-mark-error": { backgroundColor: "rgb(180 35 24 / 0.10)", boxShadow: "inset 3px 0 0 #b42318" },
  ".cm-mark-warning": { backgroundColor: "rgb(196 140 20 / 0.10)", boxShadow: "inset 3px 0 0 #c48c14" },
  ".cm-panels": { backgroundColor: "#fdf8f7", color: "#1b2e3c", borderColor: "#e6d0ce" },
  ".cm-panels input, .cm-panels button": { fontFamily: "inherit", fontSize: "13px" },
  ".cm-textfield": { border: "1px solid #cfb5b2", borderRadius: "6px", padding: "2px 6px", backgroundColor: "#fff" },
  ".cm-tooltip": { border: "1px solid #e6d0ce", borderRadius: "10px", backgroundColor: "#fdf8f7", overflow: "hidden" },
  ".cm-tooltip-autocomplete > ul > li": { padding: "3px 10px", fontFamily: "ui-monospace, monospace", fontSize: "13px" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "#1b2e3c", color: "#f3e3e2" },
  ".cm-completionDetail": { marginLeft: "10px", fontStyle: "normal", color: "#7c6f6d", fontFamily: "Inter, sans-serif" },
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

/**
 * The nonce the page's Content Security Policy was sent with. After a
 * client-side navigation the server renders a fresh nonce, but the browser
 * still enforces the policy of the first page load, so take the nonce from
 * a script already on the page and use the prop only as a fallback.
 */
function cspNonce(fallback?: string) {
  if (typeof document !== "undefined") {
    const fromPage = document.querySelector<HTMLScriptElement>("script[nonce]")?.nonce;
    if (fromPage) return fromPage;
  }
  return fallback;
}

export const Inkwell = forwardRef<InkwellHandle, Props>(function Inkwell(props, ref) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const states = useRef(new Map<string, EditorState>());
  const current = useRef<string | null>(null);
  const callbacks = useRef(props);
  // Refreshed every render, read lazily by editor callbacks.
  useEffect(() => {
    callbacks.current = props;
  });

  const visual = useRef({ on: false, compartment: new Compartment() });
  const extensions = useRef<Extension[] | null>(null);
  const getExtensions = () => {
    if (extensions.current) return extensions.current;
    extensions.current = [
      cspNonce(props.nonce) ? EditorView.cspNonce.of(cspNonce(props.nonce)!) : [],
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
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
      autocompletion({ override: [makeCompletionSource(() => callbacks.current.completions)], icons: false }),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      search({ top: true }),
      EditorView.lineWrapping,
      lineMarksField,
      flashField,
      marksField,
      redline(),
      spellcheck(
        () => callbacks.current.getSpeller?.() ?? null,
        (m) => callbacks.current.onSpellMenu?.(m),
      ),
      markClicks((id) => callbacks.current.onMarkClick?.(id)),
      inkTheme,
      visual.current.compartment.of([]),
      EditorState.readOnly.of(Boolean(props.readOnly)),
      keymap.of([
        { key: "Mod-s", preventDefault: true, run: () => (callbacks.current.onSave(), true) },
        { key: "Mod-Enter", preventDefault: true, run: () => (callbacks.current.onBuild(), true) },
        { key: "Mod-Alt-m", preventDefault: true, run: () => (callbacks.current.onComment?.(), true) },
        { key: "Mod-Alt-j", preventDefault: true, run: () => (callbacks.current.onLocate?.(), true) },
        ...closeBracketsKeymap,
        ...completionKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...foldKeymap,
        indentWithTab,
      ]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) callbacks.current.onChange(u.state.doc.toString());
        if (u.selectionSet || u.docChanged) {
          const line = u.state.doc.lineAt(u.state.selection.main.head).number;
          if (line !== u.startState.doc.lineAt(Math.min(u.startState.selection.main.head, u.startState.doc.length)).number || u.docChanged)
            callbacks.current.onCursor?.(line);
        }
        const before = u.startState.field(draftField, false) ?? null;
        const after = u.state.field(draftField, false) ?? null;
        if (before !== after) callbacks.current.onDraft?.(after);
      }),
      EditorView.contentAttributes.of({ "aria-label": "LaTeX source", spellcheck: "false" }),
    ];
    return extensions.current;
  };

  useEffect(() => {
    if (!host.current) return;
    const v = new EditorView({ parent: host.current, state: EditorState.create({ doc: "", extensions: getExtensions() }) });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
      // A new view starts empty, so nothing is "open" in it yet (this also
      // keeps React's development double-mount from showing a blank file).
      current.current = null;
    };
    // The editor is created once; later prop changes go through the handle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    view.current?.dispatch({ effects: setLineMarks.of(props.marks) });
  }, [props.marks]);

  useImperativeHandle(ref, () => ({
    open(docId: string, text: string, live?: Extension) {
      const v = view.current;
      if (!v) return;
      if (current.current === docId) return;
      if (current.current) states.current.set(current.current, v.state);
      const saved = states.current.get(docId);
      const own = live ?? [history(), keymap.of(historyKeymap)];
      v.setState(saved ?? EditorState.create({ doc: text, extensions: [getExtensions(), own] }));
      current.current = docId;
      v.dispatch({
        effects: [setLineMarks.of(callbacks.current.marks), visual.current.compartment.reconfigure(visual.current.on ? visualMode() : [])],
      });
    },
    forget(docId: string) {
      states.current.delete(docId);
      if (current.current === docId) current.current = null;
    },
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
      v.dispatch({ selection: { anchor: pos }, effects: [EditorView.scrollIntoView(pos, { y: "center" }), setFlash.of(n)] });
      setTimeout(() => {
        if (view.current === v) v.dispatch({ effects: setFlash.of(null) });
      }, 1600);
      v.focus();
    },
    focus: () => view.current?.focus(),
    setMarks(marks: Mark[]) {
      view.current?.dispatch({ effects: setMarks.of(marks) });
    },
    setSuggestMode(on: boolean) {
      view.current?.dispatch({ effects: [suggestModeEffect.of(on), ...(on ? [] : [setDraft.of(null)])] });
    },
    clearDraft() {
      view.current?.dispatch({ effects: setDraft.of(null) });
    },
    selection() {
      const v = view.current;
      if (!v) return null;
      const { from, to } = v.state.selection.main;
      return { from, to, text: v.state.sliceDoc(from, to), line: v.state.doc.lineAt(from).number };
    },
    setVisual(on: boolean) {
      visual.current.on = on;
      view.current?.dispatch({ effects: visual.current.compartment.reconfigure(on ? visualMode() : []) });
    },
    respell() {
      view.current?.dispatch({ effects: respell.of(null) });
    },
    typeOver(from: number, to: number, text: string) {
      const v = view.current;
      if (!v || from > v.state.doc.length) return;
      v.dispatch({ changes: { from, to: Math.min(to, v.state.doc.length), insert: text }, userEvent: "input.type", selection: { anchor: from + text.length } });
      v.focus();
    },
    replaceRange(from: number, to: number, insert: string) {
      const v = view.current;
      if (!v) return;
      const len = v.state.doc.length;
      v.dispatch({ changes: { from: Math.min(from, len), to: Math.min(to, len), insert } });
    },
    lineAt: (pos: number) => {
      const v = view.current;
      return v ? v.state.doc.lineAt(Math.min(pos, v.state.doc.length)).number : 1;
    },
    textBetween: (from: number, to: number) => view.current?.state.sliceDoc(from, to) ?? "",
    length: () => view.current?.state.doc.length ?? 0,
    scrollTo(pos: number) {
      const v = view.current;
      if (!v) return;
      const p = Math.min(pos, v.state.doc.length);
      v.dispatch({ effects: EditorView.scrollIntoView(p, { y: "center" }) });
    },
  }));

  return <div ref={host} className="h-full min-h-0 overflow-hidden" />;
});
