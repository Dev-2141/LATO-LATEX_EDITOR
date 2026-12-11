import { describe, expect, it } from "vitest";
import { nonProseRanges, proseWords } from "@/lib/spell/extract";

const words = (text: string) => proseWords(text, nonProseRanges(text)).map((w) => w.word);

describe("spell check: which words are prose", () => {
  it("skips the preamble, commands, labels, refs, cites and options", () => {
    const text = String.raw`\documentclass[a4paper]{article}
\usepackage{amsmath}
\title{Ignored in preamble}
\begin{document}
\section{Intorduction}\label{sec:intro}
See \cref{fig:setup} and \cite{knuth84,lamport}, then \textbf{boldd} words.
\includegraphics[width=0.5\linewidth]{figures/plot_v2.png}
\end{document}`;
    expect(words(text)).toEqual(["Intorduction", "See", "and", "then", "boldd", "words"]);
  });

  it("skips maths, code and comments, but not escaped percent or dollar signs", () => {
    const text = String.raw`Speed is $v = d/t$ and \(x^2\) and
\[ \sum_i a_i \]
\begin{equation} E = mc^2 \label{eq:x} \end{equation}
\begin{verbatim}
def fnuction(): pass
\end{verbatim}
We pay 50\% here % a commment we ignore
It costs \$5 extra \verb|raw_text| done.`;
    expect(words(text)).toEqual(["Speed", "is", "and", "and", "We", "pay", "here", "It", "costs", "extra", "done"]);
  });

  it("keeps the prose part of \\href and \\multicolumn, and environment content", () => {
    const text = String.raw`\href{https://exmaple.org}{our webiste} and
\begin{tabular}{ll} \multicolumn{2}{c}{both cellz} \\ \end{tabular}
\begin{itemize}[noitemsep] \item frist point \end{itemize}`;
    expect(words(text)).toEqual(["our", "webiste", "and", "both", "cellz", "frist", "point"]);
  });

  it("leaves out acronyms, names glued to digits or underscores, single letters and camelCase", () => {
    expect(words("The LASER at 1550nm and x_max used iPhone and McDonald a b")).toEqual(["The", "at", "and", "used", "and"]);
  });

  it("handles accents and apostrophes", () => {
    expect(words("naïve café isn’t don't")).toEqual(["naïve", "café", "isn’t", "don't"]);
  });

  it("returns positions that point at the words, and can look at just a slice", () => {
    const text = "\\section{Helo}\nSecond lien here.";
    const skip = nonProseRanges(text);
    const all = proseWords(text, skip);
    for (const w of all) expect(text.slice(w.from, w.to)).toBe(w.word);
    const tail = proseWords(text, skip, text.indexOf("lien"), text.length);
    expect(tail.map((w) => w.word)).toEqual(["lien", "here"]);
  });
});
