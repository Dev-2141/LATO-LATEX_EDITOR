import { describe, expect, it } from "vitest";
import { strToU8, unzipSync, zipSync } from "fflate";
import { guessEngine, guessMain, prepareFiles, readZip, safePath, stripCommonFolder } from "@/lib/bridges/archive";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const MAIN = "\\documentclass{article}\n\\begin{document}\nHi\n\\end{document}\n";

describe("zip import", () => {
  it("reads a normal project, drops the wrapper folder, build output and junk", () => {
    const zip = zipSync({
      "paper-main/main.tex": strToU8(MAIN),
      "paper-main/sections/intro.tex": strToU8("Intro"),
      "paper-main/figs/a.png": PNG,
      "paper-main/main.aux": strToU8("x"),
      "paper-main/main.synctex.gz": new Uint8Array([1, 2]),
      "__MACOSX/paper-main/._main.tex": strToU8("x"),
      "paper-main/.git/config": strToU8("x"),
      "paper-main/notes.docx": strToU8("x"),
    });
    const { files, skipped } = readZip(zip);
    const { ready, skipped: more } = prepareFiles(files);
    expect(ready.map((f) => f.path)).toEqual(["figs/a.png", "main.tex", "sections/intro.tex"]);
    expect([...skipped, ...more].map((s) => s.path)).toEqual(["paper-main/notes.docx"]);
    expect(guessMain(ready)).toBe("main.tex");
  });

  it("refuses path tricks", () => {
    expect(safePath("../../etc/passwd.tex")).toBeNull();
    expect(safePath("/abs/x.tex")).toBe("abs/x.tex");
    expect(safePath("C:/x.tex")).toBeNull();
    expect(safePath("a\\..\\b.tex")).toBeNull();
    expect(safePath("ok/.hidden.tex")).toBe("ok/hidden.tex");
    expect(safePath("Résumé (final).TEX")).toBe("Resume -final-.tex");
    const { ready, skipped } = prepareFiles([{ path: "../evil.tex", bytes: strToU8("x") }, { path: "fine.tex", bytes: strToU8("y") }]);
    expect(ready.map((f) => f.path)).toEqual(["fine.tex"]);
    expect(skipped[0].reason).toBe("name not allowed");
  });

  it("keeps the top folder of a zip dropped into a project", () => {
    const files = [{ path: "appendix/a.tex", bytes: strToU8("a") }, { path: "appendix/b.tex", bytes: strToU8("b") }];
    expect(prepareFiles(files).ready.map((f) => f.path)).toEqual(["a.tex", "b.tex"]);
    expect(prepareFiles(files, { keepTopFolder: true }).ready.map((f) => f.path)).toEqual(["appendix/a.tex", "appendix/b.tex"]);
  });

  it("checks real file types and text encoding", () => {
    const { ready, skipped } = prepareFiles([
      { path: "fake.png", bytes: strToU8("<svg onload=alert(1)>") },
      { path: "bad.tex", bytes: new Uint8Array([0xff, 0xfe, 0x00]) },
      { path: "good.png", bytes: PNG },
    ]);
    expect(ready.map((f) => f.path)).toEqual(["good.png"]);
    expect(skipped.map((s) => s.path)).toEqual(["fake.png", "bad.tex"]);
  });

  it("stops zip bombs: lying size headers can't make a file grow", () => {
    const big = new Uint8Array(5 * 1024 * 1024); // 5 MB of zeros packs to a few KB
    const zip = zipSync({ "main.tex": big }, { level: 9 });
    // Ratio check alone catches this one.
    expect(readZip(zip).files).toHaveLength(0);
    // Now lie in the headers: claim 10 bytes unpacked.
    const lied = zip.slice();
    const dv = new DataView(lied.buffer);
    for (let i = 0; i < lied.length - 4; i++) {
      const sig = dv.getUint32(i, true);
      if (sig === 0x04034b50) dv.setUint32(i + 22, 10, true);
      if (sig === 0x02014b50) dv.setUint32(i + 24, 10, true);
    }
    let out: Uint8Array | undefined;
    try {
      out = unzipSync(lied)["main.tex"];
    } catch {
      out = undefined;
    }
    expect(out === undefined || out.length <= 10).toBe(true);
  });

  it("caps entries and total size", () => {
    const many: Record<string, Uint8Array> = {};
    for (let i = 0; i < 30; i++) many[`f${i}.tex`] = strToU8("x");
    expect(() => readZip(zipSync(many), { zipBytes: 1e9, entries: 20, totalBytes: 1e9, ratio: 200 })).toThrow(/more than 20 files/);
    expect(() => readZip(strToU8("not a zip"))).toThrow(/isn't a .zip/);
  });

  it("guesses the main file and engine", () => {
    const files = prepareFiles([
      { path: "chapters/one.tex", bytes: strToU8("\\chapter{One}") },
      { path: "src/thesis.tex", bytes: strToU8("% \\documentclass{x}\n\\documentclass{report}\\usepackage{fontspec}\\begin{document}\\end{document}") },
      { path: "old/draft.tex", bytes: strToU8(MAIN) },
    ]).ready;
    expect(guessMain(files)).toBe("src/thesis.tex");
    expect(guessEngine("\\usepackage{fontspec}")).toBe("xelatex");
    expect(guessEngine("% \\usepackage{fontspec}")).toBe("pdflatex");
    expect(guessEngine("\\directlua{x}")).toBe("lualatex");
    expect(stripCommonFolder(["a/b.tex", "c.tex"])("a/b.tex")).toBe("a/b.tex");
  });
});
