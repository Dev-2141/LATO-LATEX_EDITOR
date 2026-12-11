"use client";

import { Annotation, EditorSelection, EditorState, Prec, RangeSetBuilder, StateEffect, StateField, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import { keymap } from "@codemirror/view";
import * as Y from "yjs";
import type { Awareness } from "y-protocols/awareness";

/**
 * CodeMirror pieces for Pair-write, Margin notes and Redline. Everything is
 * styled with classes (eight fixed colours), never inline styles, so it works
 * under LATO's strict Content Security Policy.
 */

// --- Live text + other people's cursors ----------------------------------------------

class CaretWidget extends WidgetType {
  constructor(
    readonly name: string,
    readonly color: number,
  ) {
    super();
  }
  eq(other: CaretWidget) {
    return other.name === this.name && other.color === this.color;
  }
  toDOM() {
    const caret = document.createElement("span");
    caret.className = `cm-pw-caret cm-pw-c${this.color}`;
    caret.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "cm-pw-name";
    label.textContent = this.name;
    caret.appendChild(label);
    return caret;
  }
  ignoreEvent() {
    return true;
  }
}

function remoteCursors(text: Y.Text, awareness: Awareness) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet = Decoration.none;
      private scheduled = false;
      private dead = false;
      // Redraw when someone else's cursor moves. Our own cursor changes are
      // published from inside an editor update, so never redraw synchronously.
      private listener = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }) => {
        const others = [...added, ...updated, ...removed].some((id) => id !== awareness.clientID);
        if (!others || this.scheduled) return;
        this.scheduled = true;
        requestAnimationFrame(() => {
          this.scheduled = false;
          if (!this.dead) this.view.dispatch({ annotations: cursorsChanged.of(true) });
        });
      };
      constructor(readonly view: EditorView) {
        awareness.on("change", this.listener);
        this.decorations = this.build(view.state);
      }
      update(u: ViewUpdate) {
        // Publish our own cursor as positions that follow the text.
        if (u.selectionSet || u.focusChanged || u.docChanged) {
          const sel = u.view.hasFocus ? u.state.selection.main : null;
          const prev = awareness.getLocalState()?.cursor ?? null;
          if (sel) {
            const anchor = Y.createRelativePositionFromTypeIndex(text, sel.anchor);
            const head = Y.createRelativePositionFromTypeIndex(text, sel.head);
            const same =
              prev &&
              Y.compareRelativePositions(Y.createRelativePositionFromJSON(prev.anchor), anchor) &&
              Y.compareRelativePositions(Y.createRelativePositionFromJSON(prev.head), head);
            if (!same) awareness.setLocalStateField("cursor", { anchor, head });
          }
        }
        if (u.docChanged || u.transactions.some((t) => t.annotation(cursorsChanged))) this.decorations = this.build(u.state);
      }
      build(state: EditorState) {
        const doc = text.doc;
        if (!doc) return Decoration.none;
        const ranges: Range<Decoration>[] = [];
        awareness.getStates().forEach((s, clientId) => {
          if (clientId === awareness.clientID || !s.cursor?.anchor || !s.cursor?.head || !s.user) return;
          const a = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(s.cursor.anchor), doc);
          const h = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(s.cursor.head), doc);
          if (!a || !h || a.type !== text || h.type !== text) return;
          const len = state.doc.length;
          const from = Math.min(a.index, h.index, len);
          const to = Math.min(Math.max(a.index, h.index), len);
          const color = Number(s.user.color ?? 0) % 8;
          if (to > from) ranges.push(Decoration.mark({ class: `cm-pw-sel cm-pw-s${color}` }).range(from, to));
          ranges.push(
            Decoration.widget({ widget: new CaretWidget(String(s.user.name ?? "Someone").slice(0, 40), color), side: h.index > a.index ? -1 : 1 }).range(Math.min(h.index, len)),
          );
        });
        return Decoration.set(ranges, true);
      }
      destroy() {
        this.dead = true;
        awareness.off("change", this.listener);
      }
    },
    { decorations: (v) => v.decorations },
  );
}

const cursorsChanged = Annotation.define<boolean>();

const PALETTE = ["#b42318", "#1f6f8b", "#2f6b4f", "#8a4b0f", "#6b3fa0", "#a3195b", "#3b5bdb", "#5c6b00"];

const liveTheme = EditorView.baseTheme(
  Object.fromEntries([
    [".cm-pw-caret", { position: "relative", borderLeft: "2px solid", marginLeft: "-1px", marginRight: "-1px", boxSizing: "border-box" }],
    [
      ".cm-pw-name",
      {
        position: "absolute",
        top: "-1.35em",
        left: "-2px",
        fontSize: "11px",
        fontFamily: "Inter, system-ui, sans-serif",
        fontWeight: "600",
        lineHeight: "1.3",
        padding: "0 5px",
        borderRadius: "4px 4px 4px 0",
        color: "#fff",
        whiteSpace: "nowrap",
        pointerEvents: "none",
        userSelect: "none",
        opacity: "0.92",
        zIndex: "5",
      },
    ],
    ...PALETTE.flatMap((c, i) => [
      [`.cm-pw-c${i}`, { borderLeftColor: c }],
      [`.cm-pw-c${i} .cm-pw-name`, { backgroundColor: c }],
      [`.cm-pw-s${i}`, { backgroundColor: `${c}26` }],
    ]),
    // Margin notes and suggestions
    [".cm-note", { backgroundColor: "rgb(255 205 90 / 0.35)", borderBottom: "2px solid rgb(214 150 20 / 0.7)", cursor: "pointer" }],
    [".cm-note-active", { backgroundColor: "rgb(255 190 60 / 0.6)" }],
    [".cm-sug-del", { textDecoration: "line-through", textDecorationColor: "#b42318", textDecorationThickness: "2px", backgroundColor: "rgb(180 35 24 / 0.08)", cursor: "pointer" }],
    [
      ".cm-sug-ins",
      { color: "#1f6b3a", backgroundColor: "rgb(47 160 90 / 0.14)", borderBottom: "2px solid rgb(47 140 80 / 0.7)", borderRadius: "2px", cursor: "pointer", whiteSpace: "pre-wrap" },
    ],
    [".cm-sug-draft.cm-sug-ins", { borderBottomStyle: "dashed" }],
    [".cm-sug-draft.cm-sug-del", { textDecorationStyle: "dashed" }],
    [".cm-sug-active", { outline: "2px solid rgb(27 46 60 / 0.35)", outlineOffset: "1px" }],
  ]),
);

/** Binds an editor to a shared document: text, undo, and everyone's cursors. */
export function liveExtension(text: Y.Text, awareness: Awareness, undo: Y.UndoManager): Extension {
  return [yCollab(text, null, { undoManager: undo }), remoteCursors(text, awareness), Prec.high(keymap.of(yUndoManagerKeymap)), liveTheme];
}

// --- Margin notes and suggestions shown in the text -------------------------------------

export type Mark =
  | { kind: "note"; id: string; from: number; to: number; active: boolean }
  | { kind: "suggestion"; id: string; from: number; to: number; insert: string; active: boolean; draft?: boolean };

export const setMarks = StateEffect.define<Mark[]>();

class InsertWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly id: string,
    readonly cls: string,
  ) {
    super();
  }
  eq(o: InsertWidget) {
    return o.text === this.text && o.id === this.id && o.cls === this.cls;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = this.cls;
    s.dataset.mark = this.id;
    s.textContent = this.text;
    return s;
  }
  ignoreEvent() {
    return false;
  }
}

function buildMarks(state: EditorState, marks: Mark[]) {
  const len = state.doc.length;
  const ranges: Range<Decoration>[] = [];
  for (const m of marks) {
    const from = Math.max(0, Math.min(m.from, len));
    const to = Math.max(from, Math.min(m.to, len));
    if (m.kind === "note") {
      if (to > from) ranges.push(Decoration.mark({ class: `cm-note${m.active ? " cm-note-active" : ""}`, attributes: { "data-mark": m.id } }).range(from, to));
      continue;
    }
    const extra = `${m.draft ? " cm-sug-draft" : ""}${m.active ? " cm-sug-active" : ""}`;
    if (to > from) ranges.push(Decoration.mark({ class: `cm-sug-del${extra}`, attributes: { "data-mark": m.id } }).range(from, to));
    if (m.insert) ranges.push(Decoration.widget({ widget: new InsertWidget(m.insert, m.id, `cm-sug-ins${extra}`), side: -1 }).range(to));
  }
  return Decoration.set(ranges, true);
}

export const marksField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) if (e.is(setMarks)) deco = buildMarks(tr.state, e.value);
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** Clicking a highlighted note or suggestion reports its id. */
export function markClicks(onClick: (id: string) => void) {
  return EditorView.domEventHandlers({
    mousedown(e) {
      const el = (e.target as HTMLElement | null)?.closest?.("[data-mark]") as HTMLElement | null;
      if (el?.dataset.mark) onClick(el.dataset.mark);
      return false;
    },
  });
}

// --- Redline: typing becomes a suggestion ------------------------------------------------

export type Draft = { from: number; to: number; insert: string; key: number };

export const setDraft = StateEffect.define<Draft | null>();
export const suggestModeEffect = StateEffect.define<boolean>();

export const draftField = StateField.define<Draft | null>({
  create: () => null,
  update(d, tr) {
    for (const e of tr.effects) if (e.is(setDraft)) return e.value;
    if (d && tr.docChanged) {
      const from = tr.changes.mapPos(d.from, 1);
      const to = Math.max(from, tr.changes.mapPos(d.to, -1));
      return { ...d, from, to };
    }
    return d;
  },
});

export const suggestModeField = StateField.define<boolean>({
  create: () => false,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(suggestModeEffect)) return e.value;
    return v;
  },
});

let draftKeys = 1;

/**
 * In suggest mode, the user's own typing never changes the text. Each edit
 * is folded into a draft suggestion: a struck-out range plus inserted text.
 * Typing or deleting right at the end of the draft extends it; an edit
 * anywhere else starts a new one. Changes from other people, restores and
 * accepted suggestions are not user input, so they pass through.
 */
const redlineFilter = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.startState.field(suggestModeField, false)) return tr;
  const isUser = tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("move") || tr.isUserEvent("undo") || tr.isUserEvent("redo");
  if (!isUser) return tr;

  const changes: { fromA: number; toA: number; ins: string }[] = [];
  tr.changes.iterChanges((fromA, toA, _fb, _tb, inserted) => changes.push({ fromA, toA, ins: inserted.toString() }));
  const start = tr.startState;
  const keep = { selection: start.selection, scrollIntoView: true };
  if (changes.length !== 1 || tr.isUserEvent("undo") || tr.isUserEvent("redo")) return keep;

  const { fromA, toA, ins } = changes[0];
  const d = start.field(draftField, false) ?? null;
  let next: Draft;
  if (d && fromA === d.to && toA === d.to) {
    next = { ...d, insert: d.insert + ins };
  } else if (d && ins === "" && toA === d.to && fromA < d.to) {
    const n = toA - fromA;
    if (d.insert.length >= n) next = { ...d, insert: d.insert.slice(0, d.insert.length - n) };
    else next = { ...d, insert: "", from: Math.max(0, d.from - (n - d.insert.length)) };
  } else if (d && ins === "" && fromA === d.to && toA > d.to) {
    next = { ...d, to: toA };
  } else {
    next = { from: fromA, to: toA, insert: ins, key: draftKeys++ };
  }
  return { effects: setDraft.of(next), selection: EditorSelection.cursor(next.to), scrollIntoView: true };
});

/** Draws the draft suggestion while it's being typed. */
const draftDecorations = EditorView.decorations.compute([draftField], (state) => {
  const d = state.field(draftField, false);
  if (!d) return Decoration.none;
  const b = new RangeSetBuilder<Decoration>();
  const len = state.doc.length;
  const from = Math.min(d.from, len);
  const to = Math.min(Math.max(d.to, from), len);
  if (to > from) b.add(from, to, Decoration.mark({ class: "cm-sug-del cm-sug-draft" }));
  if (d.insert) b.add(to, to, Decoration.widget({ widget: new InsertWidget(d.insert, "draft", "cm-sug-ins cm-sug-draft"), side: -1 }));
  return b.finish();
});

export function redline(): Extension {
  return [suggestModeField, draftField, redlineFilter, draftDecorations];
}

/** A change that skips suggest mode (accepting a suggestion, restoring a file). */
export const direct = Annotation.define<boolean>();
