import { describe, expect, it } from "vitest";
import { buildOutline, plainTitle, projectSymbols, readingOrder, stripComments, wordCount } from "@/lib/tex/project-index";

const files = new Map<string, string>([
  [
    "main.tex",
    [
      "\\documentclass{report}",
      "\\newcommand{\\vect}[1]{\\mathbf{#1}}",
      "\\DeclareMathOperator{\\Tr}{Tr}",
      "\\title{A Study of Light} % not counted as body text",
      "\\begin{document}",
      "\\maketitle",
      "Opening words here.", // 3
      "\\input{chapters/intro}",
      "\\include{chapters/method.tex}",
      "% \\section{Commented out}",
      "\\end{document}",
    ].join("\n"),
  ],
  [
    "chapters/intro.tex",
    [
      "\\chapter{Introduction to \\emph{Optics}}\\label{ch:intro}",
      "Light travels fast.\\footnote{Very fast indeed.} See \\cref{eq:e} and \\cite{knuth}.", // 3 + footnote 3; "See" "and" = 2
      "\\section*{A note}",
      "We write $E=mc^2$ inline and", // 4 (We write inline and)
      "\\begin{equation}E = mc^2\\label{eq:e}\\end{equation}",
      "\\begin{figure}[h]\\centering\\includegraphics[width=3cm]{a.png}\\caption{A small picture}\\label{fig:a}\\end{figure}",
      "\\textbf{Bold words} count, 50\\% too.", // Bold words count 50 too = 5
    ].join("\n"),
  ],
  [
    "chapters/method.tex",
    [
      "\\section[Short]{Method and \\texorpdfstring{$x$}{x} things}",
      "% words in a comment do not count",
      "Visit \\href{https://example.com}{our site} now.", // Visit our site now = 4
      "\\begin{tabular}{ll} a & b \\\\ \\multicolumn{2}{c}{both cells} \\end{tabular}", // a b both cells = 4
      "\\begin{verbatim}",
      "not counted at all",
      "\\end{verbatim}",
      "\\input{chapters/method}", // a loop: skipped
    ].join("\n"),
  ],
]);

describe("project index", () => {
  it("strips comments but keeps escaped percent signs and line numbers", () => {
    expect(stripComments("a % b\nc 50\\% d % e\n\\\\% f")).toBe("a \nc 50\\% d \n\\\\");
  });

  it("follows \\input and \\include in order and stops at loops", () => {
    expect(readingOrder("main.tex", files).map((p) => p.file)).toEqual([
      "main.tex",
      "chapters/intro.tex",
      "main.tex",
      "chapters/method.tex",
      "chapters/method.tex",
      "main.tex",
    ]);
  });

  it("builds the outline with files and lines, skipping comments", () => {
    expect(buildOutline("main.tex", files).map((o) => [o.kind, o.title, o.file, o.line, o.starred])).toEqual([
      ["chapter", "Introduction to Optics", "chapters/intro.tex", 1, false],
      ["section", "A note", "chapters/intro.tex", 3, true],
      ["section", "Method and x things", "chapters/method.tex", 1, false],
    ]);
  });

  it("collects labels and user commands for autocomplete", () => {
    const s = projectSymbols(files);
    expect(s.labels.map((l) => l.name).sort()).toEqual(["ch:intro", "eq:e", "fig:a"]);
    expect(s.labels.find((l) => l.name === "fig:a")).toMatchObject({ file: "chapters/intro.tex", line: 6 });
    expect(s.commands).toEqual(
      expect.arrayContaining([
        { name: "vect", args: 1, file: "main.tex" },
        { name: "Tr", args: 0, file: "main.tex" },
      ]),
    );
  });

  it("counts words like a reader would", () => {
    const wc = wordCount("main.tex", files);
    expect(wc.words).toBe(3 + 3 + 2 + 4 + 5 + 4 + 4);
    expect(wc.headings).toBe(3 + 2 + 4); // Introduction to Optics / A note / Method and x things
    expect(wc.captions).toBe(3);
    expect(wc.footnotes).toBe(3);
    expect(wc.inlineMath).toBe(2); // $E=mc^2$ and the $x$ in a heading
    expect(wc.displayMath).toBe(1);
    expect(wc.files).toBe(3);
    expect(wc.bySection.map((s) => [s.title, s.words])).toEqual([
      ["(before the first heading)", 3],
      ["Introduction to Optics", 5],
      ["A note", 9],
      ["Method and x things", 8],
    ]);
  });

  it("turns heading source into plain text", () => {
    expect(plainTitle("The \\textbf{big} idea~again\\label{x}")).toBe("The big idea again");
  });
});
