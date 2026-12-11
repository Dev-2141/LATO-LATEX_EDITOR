import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { forwardSearch, matchProjectPath, parseSynctex, reverseSearch } from "@/lib/tex/synctex";

// Built by Forge from a two-file, two-page project:
//   main.tex 3 \section{Hello} 4 Some words here. 6 Second paragraph on line six.
//            7 \input{chapters/intro} 9 Page two starts here. 10 \[ x^2 + y^2 \]
//   chapters/intro.tex 2 Intro text from the chapter file. 4 More intro.
// Word positions below come from pdftotext -bbox on the same PDF.
const text = gunzipSync(readFileSync(new URL("../fixtures/jump.synctex.gz", import.meta.url))).toString("utf8");
const paths = ["main.tex", "chapters/intro.tex", "refs.bib"];
const index = parseSynctex(text, paths);

const inside = (r: { x: number; y: number; w: number; h: number }, x: number, y: number) =>
  x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

describe("Jump-link (SyncTeX)", () => {
  it("knows only the project's own files", () => {
    expect([...index.files.values()].sort()).toEqual(["chapters/intro.tex", "main.tex"]);
    expect(matchProjectPath("/tmp/forge-jobs/x/./chapters/intro.tex", paths)).toBe("chapters/intro.tex");
    expect(matchProjectPath("/usr/share/texlive/texmf-dist/tex/latex/base/article.cls", paths)).toBeNull();
    expect(matchProjectPath("./chapters/intro", paths)).toBe("chapters/intro.tex");
  });

  it("finds a source line in the PDF (forward)", () => {
    const six = forwardSearch(index, "main.tex", 6)!;
    expect(six.page).toBe(1);
    // "Second" sits at x 148.7-179.2, y 161.6-170.5
    expect(six.rects.some((r) => inside(r, 160, 166))).toBe(true);

    const intro = forwardSearch(index, "chapters/intro.tex", 4)!; // "More intro." y 173.6-182.4
    expect(intro.page).toBe(1);
    expect(intro.rects.some((r) => inside(r, 160, 178))).toBe(true);

    const two = forwardSearch(index, "main.tex", 9)!; // "Page two starts here." on page 2
    expect(two.page).toBe(2);
    expect(two.rects.some((r) => inside(r, 180, 132))).toBe(true);
  });

  it("skips to the next line that makes output (blank lines, comments)", () => {
    const fromBlank = forwardSearch(index, "main.tex", 5)!;
    expect(fromBlank.page).toBe(1);
    const fromComment = forwardSearch(index, "chapters/intro.tex", 1)!;
    expect(fromComment.rects.some((r) => inside(r, 300, 166))).toBe(true); // "Intro text…" shares the line
  });

  it("finds the source line behind a click (reverse)", () => {
    expect(reverseSearch(index, 1, 175, 154)).toEqual({ file: "main.tex", line: 4 }); // "words"
    expect(reverseSearch(index, 1, 200, 166)).toEqual({ file: "main.tex", line: 6 }); // "paragraph"
    expect(reverseSearch(index, 1, 380, 166)).toEqual({ file: "chapters/intro.tex", line: 2 }); // "chapter"
    expect(reverseSearch(index, 1, 185, 178)).toEqual({ file: "chapters/intro.tex", line: 4 }); // "intro."
    expect(reverseSearch(index, 2, 200, 132)).toEqual({ file: "main.tex", line: 9 }); // "starts"
    expect(reverseSearch(index, 2, 305, 144)).toEqual({ file: "main.tex", line: 10 }); // the equation
  });

  it("gives the nearest line for a click in a margin, and nothing for a missing page", () => {
    expect(reverseSearch(index, 1, 40, 154)?.line).toBe(4);
    expect(reverseSearch(index, 9, 100, 100)).toBeNull();
  });

  it("ignores junk input", () => {
    const junk = parseSynctex("Content:\n{1\n(garbage\nx1,2\n}1\n", ["main.tex"]);
    expect(reverseSearch(junk, 1, 1, 1)).toBeNull();
    expect(forwardSearch(junk, "main.tex", 1)).toBeNull();
  });
});
