import { test } from "node:test";
import assert from "node:assert/strict";
import { safeRelativePath } from "../paths.mjs";

test("accepts normal project paths", () => {
  for (const p of ["main.tex", "chapters/intro.tex", "figs/plot 1.png", "refs.bib"]) {
    assert.equal(safeRelativePath(p), p);
  }
});

test("rejects escapes and odd paths", () => {
  for (const p of [
    "../etc/passwd", "/etc/passwd", "a/../../b", "a/./b", "./a", "a//b", "a\\b", "C:\\x",
    ".latexmkrc", "dir/.hidden", "", "a\0b", "x".repeat(201), "a/", "~/x", "$HOME/x", "a|b",
  ]) {
    assert.equal(safeRelativePath(p), null, p);
  }
  assert.equal(safeRelativePath(42), null);
});
