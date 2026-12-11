import { describe, expect, it } from "vitest";
import { EditorState, Transaction } from "@codemirror/state";
import { draftField, redline, setDraft, suggestModeEffect } from "@/components/editor/live-extensions";

function make(doc: string, suggest = true) {
  let state = EditorState.create({ doc, extensions: [redline()] });
  state = state.update({ effects: suggestModeEffect.of(suggest) }).state;
  return state;
}

/** A user edit, the way CodeMirror tags typing and deleting. */
function type(state: EditorState, from: number, to: number, insert: string, event = insert ? "input.type" : "delete.backward") {
  return state.update({ changes: { from, to, insert }, annotations: Transaction.userEvent.of(event) }).state;
}

describe("Redline suggest mode", () => {
  it("typing never changes the text; it builds a draft suggestion", () => {
    let s = make("Hello world");
    s = type(s, 5, 5, ",");
    expect(s.doc.toString()).toBe("Hello world");
    const d = s.field(draftField)!;
    expect(d.from).toBe(5);
    expect(d.to).toBe(5);
    expect(d.insert).toBe(",");
  });

  it("keeps extending the draft while typing at its end", () => {
    let s = make("Hello world");
    s = type(s, 5, 5, ",");
    for (const ch of " dear") {
      const d = s.field(draftField)!;
      s = type(s, d.to, d.to, ch);
    }
    expect(s.field(draftField)!.insert).toBe(", dear");
    expect(s.selection.main.head).toBe(5);
  });

  it("backspace first trims typed text, then strikes original text", () => {
    let s = make("Hello world");
    s = type(s, 11, 11, "!!");
    let d = s.field(draftField)!;
    s = type(s, d.to - 1, d.to, "");
    d = s.field(draftField)!;
    expect(d.insert).toBe("!");
    s = type(s, d.to - 1, d.to, "");
    s = type(s, s.field(draftField)!.to - 1, s.field(draftField)!.to, "");
    d = s.field(draftField)!;
    expect(d.insert).toBe("");
    expect(s.sliceDoc(d.from, d.to)).toBe("d");
    expect(s.doc.toString()).toBe("Hello world");
  });

  it("replacing a selection makes one suggestion", () => {
    let s = make("The quick fox");
    s = type(s, 4, 9, "slow");
    const d = s.field(draftField)!;
    expect(s.sliceDoc(d.from, d.to)).toBe("quick");
    expect(d.insert).toBe("slow");
  });

  it("an edit somewhere else starts a new draft", () => {
    let s = make("one two three");
    s = type(s, 3, 3, "!");
    const first = s.field(draftField)!.key;
    s = type(s, 13, 13, "?");
    expect(s.field(draftField)!.key).not.toBe(first);
    expect(s.field(draftField)!.from).toBe(13);
  });

  it("changes that are not typing pass through (other people, accepted suggestions)", () => {
    let s = make("abc");
    s = s.update({ changes: { from: 3, insert: "d" } }).state;
    expect(s.doc.toString()).toBe("abcd");
  });

  it("off by default: typing edits the text", () => {
    let s = make("abc", false);
    s = type(s, 3, 3, "d");
    expect(s.doc.toString()).toBe("abcd");
    expect(s.field(draftField)).toBeNull();
  });

  it("a draft follows text inserted before it by someone else", () => {
    let s = make("Hello world");
    s = type(s, 6, 11, "there");
    s = s.update({ changes: { from: 0, insert: ">> " } }).state;
    const d = s.field(draftField)!;
    expect(s.sliceDoc(d.from, d.to)).toBe("world");
    s = s.update({ effects: setDraft.of(null) }).state;
    expect(s.field(draftField)).toBeNull();
  });
});
