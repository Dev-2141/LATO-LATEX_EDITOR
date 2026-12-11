import { test } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { applyText, mergeOutsideChange, textEdits } from "../merge.mjs";

function apply(from, edits) {
  let s = from;
  for (const [i, d, ins] of edits) s = s.slice(0, i) + ins + s.slice(i + d);
  return s;
}

test("textEdits turns one text into another", () => {
  const cases = [
    ["", "abc"],
    ["abc", ""],
    ["hello world", "hello brave world"],
    ["a\nb\nc\nd\n", "a\nB\nc\nd\ne\n"],
    ["line1\nline2\nline3\n", "line0\nline1\nline3\nline4\n"],
    ["same", "same"],
  ];
  for (const [a, b] of cases) assert.equal(apply(a, textEdits(a, b)), b, JSON.stringify([a, b]));
});

test("random texts round-trip", () => {
  let seed = 7;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % n);
  const words = ["alpha", "beta", "\n", "gamma", "\\section{x}\n", " ", "δ"];
  const make = () => Array.from({ length: rnd(60) }, () => words[rnd(words.length)]).join("");
  for (let i = 0; i < 300; i++) {
    const a = make();
    const b = make();
    assert.equal(apply(a, textEdits(a, b)), b);
  }
});

test("an outside change merges with live edits made since", () => {
  const doc = new Y.Doc();
  const text = doc.getText("content");
  text.insert(0, "Title\n\nIntro paragraph.\n\nMethods.\n");
  const base = Y.encodeStateAsUpdate(doc);
  // Live typing after the last save:
  text.insert(text.toString().indexOf("Methods."), "Live note. ");
  // Meanwhile someone restored an older version with a different title:
  const theirs = "Old title\n\nIntro paragraph.\n\nMethods.\n";
  mergeOutsideChange(doc, base, theirs, "test");
  assert.equal(text.toString(), "Old title\n\nIntro paragraph.\n\nLive note. Methods.\n");
});

test("applyText leaves equal text untouched", () => {
  const doc = new Y.Doc();
  const t = doc.getText("content");
  t.insert(0, "abc");
  assert.equal(applyText(t, "abc"), false);
  assert.equal(applyText(t, "abXc"), true);
  assert.equal(t.toString(), "abXc");
});
