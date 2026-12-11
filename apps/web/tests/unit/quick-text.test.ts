import { describe, expect, it } from "vitest";
import { escapeLatex, inlineLatex, plainToLatex } from "@/lib/tex/quick-text";

describe("quick text", () => {
  it("escapes every character LaTeX treats specially", () => {
    expect(escapeLatex("50% & $3 #1 a_b {x} ~ ^ \\")).toBe(
      "50\\% \\& \\$3 \\#1 a\\_b \\{x\\} \\textasciitilde{} \\textasciicircum{} \\textbackslash{}",
    );
  });

  it("turns markdown-style emphasis, code and links into commands", () => {
    expect(inlineLatex("a **bold** and *soft* and _also soft_ and `x_1`")).toBe(
      "a \\textbf{bold} and \\emph{soft} and \\emph{also soft} and \\texttt{x\\_1}",
    );
    expect(inlineLatex("see https://example.org/a_b?q=1#top.")).toBe("see \\url{https://example.org/a_b?q=1#top}.");
  });

  it("leaves snake_case words and lone stars alone", () => {
    expect(inlineLatex("my_var is 2 * 3")).toBe("my\\_var is 2 * 3");
  });

  it("sets quotes, dashes, ellipses and abbreviations properly", () => {
    expect(inlineLatex(`He said "yes" -- 'maybe'... e.g. now, see Fig. 3`)).toBe(
      "He said ``yes''---`maybe'\\dots{} e.g.\\ now, see Fig.~3",
    );
    expect(inlineLatex("it’s “curly”")).toBe("it's ``curly''");
  });

  it("builds headings, paragraphs and lists", () => {
    const out = plainToLatex("# Intro\nFirst line\nsecond line\n\n- a\n- b\n  more b\n\n1. one\n2) two\n\n## Next\nEnd.");
    expect(out).toBe(
      [
        "\\section{Intro}",
        "",
        "First line\nsecond line",
        "",
        "\\begin{itemize}\n  \\item a\n  \\item b more b\n\\end{itemize}",
        "",
        "\\begin{enumerate}\n  \\item one\n  \\item two\n\\end{enumerate}",
        "",
        "\\subsection{Next}",
        "",
        "End.",
      ].join("\n"),
    );
  });

  it("never lets typed text open a command", () => {
    const out = plainToLatex("\\input{/etc/passwd} \\write18{rm} \\def\\x{}");
    expect(out).not.toMatch(/\\(input|write18|def)\b/);
  });
});
