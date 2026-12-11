import { describe, expect, it } from "vitest";
import { checkContent, cleanUploadName, friendlyDbError, kindForPath, parentFolders, pathProblem } from "@/lib/files/kinds";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const PDF = new TextEncoder().encode("%PDF-1.7\n");

describe("kindForPath", () => {
  it("knows text and binary files", () => {
    expect(kindForPath("main.tex")).toBe("text");
    expect(kindForPath("refs.BIB")).toBe("text");
    expect(kindForPath("figures/a.png")).toBe("binary");
    expect(kindForPath("font.otf")).toBe("binary");
  });
  it("rejects everything else", () => {
    for (const p of ["run.sh", "x.exe", "a.svg", "page.html", "noext", ".tex"]) expect(kindForPath(p)).toBeNull();
  });
});

describe("pathProblem", () => {
  it("accepts normal paths", () => {
    expect(pathProblem("chapters/intro.tex")).toBeNull();
    expect(pathProblem("Figures 2026/plot_1-a.png")).toBeNull();
    expect(pathProblem("figures", { folder: true })).toBeNull();
  });
  it("refuses traversal, hidden and odd names", () => {
    for (const p of ["../x.tex", "a/../b.tex", "/etc/x.tex", ".latexmkrc", "a/.hidden.tex", "a//b.tex", "a/", "a\\b.tex", "x\u0000.tex", "é.tex", "a;rm.tex"]) {
      expect(pathProblem(p), p).not.toBeNull();
    }
    expect(pathProblem("a".repeat(197) + ".tex")).not.toBeNull();
  });
  it("needs a supported extension for files", () => {
    expect(pathProblem("notes")).not.toBeNull();
    expect(pathProblem("script.js")).not.toBeNull();
  });
});

describe("cleanUploadName", () => {
  it("keeps the base name and lower-cases the extension", () => {
    expect(cleanUploadName("C:\\Users\\me\\Plot 1.PNG")).toBe("Plot 1.png");
    expect(cleanUploadName("../../etc/passwd.tex")).toBe("passwd.tex");
  });
  it("strips leading dots and unsafe characters", () => {
    expect(cleanUploadName(".hidden.tex")).toBe("hidden.tex");
    expect(cleanUploadName("a$b<c>.bib")).toBe("a-b-c-.bib");
  });
  it("refuses unsupported types", () => {
    expect(cleanUploadName("evil.svg")).toBeNull();
    expect(cleanUploadName("x.html")).toBeNull();
  });
});

describe("checkContent", () => {
  it("accepts real images and PDFs", () => {
    expect(checkContent("a.png", PNG)).toEqual({ kind: "binary", mime: "image/png" });
    expect(checkContent("a.jpg", JPG)).toEqual({ kind: "binary", mime: "image/jpeg" });
    expect(checkContent("a.pdf", PDF)).toEqual({ kind: "binary", mime: "application/pdf" });
  });
  it("refuses files whose bytes don't match the name", () => {
    expect(checkContent("a.png", JPG)).toHaveProperty("problem");
    expect(checkContent("a.pdf", new TextEncoder().encode("<html><script>"))).toHaveProperty("problem");
    expect(checkContent("a.png", new Uint8Array())).toHaveProperty("problem");
  });
  it("reads text as UTF-8 and drops a BOM", () => {
    expect(checkContent("a.tex", new TextEncoder().encode("\uFEFF\\section{Hi}"))).toEqual({ kind: "text", text: "\\section{Hi}" });
  });
  it("refuses binary data dressed as text", () => {
    expect(checkContent("a.tex", PNG)).toHaveProperty("problem");
    expect(checkContent("a.tex", new Uint8Array([0x61, 0, 0x62]))).toHaveProperty("problem");
  });
  it("enforces size limits", () => {
    expect(checkContent("a.tex", new Uint8Array(2 * 1024 * 1024 + 1).fill(0x61))).toHaveProperty("problem");
    const big = new Uint8Array(25 * 1024 * 1024 + 1);
    big.set(PNG);
    expect(checkContent("a.png", big)).toHaveProperty("problem");
  });
});

describe("helpers", () => {
  it("lists parent folders", () => {
    expect(parentFolders("a/b/c.tex")).toEqual(["a", "a/b"]);
    expect(parentFolders("main.tex")).toEqual([]);
  });
  it("only shows database messages we wrote", () => {
    expect(friendlyDbError({ code: "23505" }, "x")).toMatch(/already exists/);
    expect(friendlyDbError({ code: "22023", message: "the main file must end in .tex" }, "x")).toBe("The main file must end in .tex.");
    expect(friendlyDbError({ code: "XX000", message: "secret internal detail" }, "fallback")).toBe("fallback");
  });
});
