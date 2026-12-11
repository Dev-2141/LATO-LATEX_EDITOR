import { describe, expect, it } from "vitest";
import { initials, makeKey, missingFields, parsePerson, previewText, protectCaps, toBibtex, type RefInput } from "@/lib/tex/ieee-ref";

const shannon: RefInput = {
  kind: "article",
  authors: "Claude E. Shannon",
  title: "A mathematical theory of communication",
  journal: "Bell Syst. Tech. J.",
  volume: "27",
  number: "3",
  pages: "379-423",
  month: "jul",
  year: "1948",
};

describe("IEEE reference builder", () => {
  it("reads names either way round, with particles", () => {
    expect(parsePerson("Shannon, Claude E.")).toEqual({ last: "Shannon", first: "Claude E." });
    expect(parsePerson("Jean-Pierre van der Berg")).toEqual({ first: "Jean-Pierre", last: "van der Berg" });
    expect(initials("Jean-Pierre Claude")).toBe("J.-P. C.");
  });

  it("previews a journal article the IEEE way", () => {
    expect(previewText(shannon)).toBe(
      "C. E. Shannon, “A mathematical theory of communication,” Bell Syst. Tech. J., vol. 27, no. 3, pp. 379–423, Jul. 1948.",
    );
  });

  it("previews a conference paper with three authors", () => {
    expect(
      previewText({ kind: "conference", authors: "Ana Author\nBen Builder\nChen Coder", title: "Fast decoding", booktitle: "Proc. IEEE ICC", address: "Rome, Italy", month: "may", year: "2023", pages: "1-6" }),
    ).toBe("A. Author, B. Builder, and C. Coder, “Fast decoding,” in Proc. IEEE ICC, Rome, Italy, May 2023, pp. 1–6.");
  });

  it("writes escaped BibTeX with protected acronyms", () => {
    const bib = toBibtex({ ...shannon, title: "MIMO & LaTeX at 50%", doi: "https://doi.org/10.1/x_y" }, "k1");
    expect(bib).toContain("@article{k1,");
    expect(bib).toContain("author  = {Shannon, Claude E.}");
    expect(bib).toContain("title   = {{MIMO} \\& {LaTeX} at 50\\%}");
    expect(bib).toContain("pages   = {379--423}");
    expect(bib).toContain("month   = jul,");
    expect(bib).toContain("doi     = {10.1/x_y}");
    expect(bib).toContain("note    = {doi: 10.1/x\\_y}");
    expect(protectCaps("the 5G era")).toBe("the {5G} era");
  });

  it("cannot be used to inject LaTeX or break out of the entry", () => {
    const bib = toBibtex({ kind: "book", authors: "A}, title={x", title: "\\input{/etc/passwd}", publisher: "P", year: "2020" }, "k");
    expect(bib).not.toMatch(/\\input/);
    expect(bib.match(/@/g)).toHaveLength(1);
    expect(bib.split("\n").filter((l) => /^\s+title/.test(l))).toHaveLength(1);
  });

  it("makes short unique keys and lists missing fields", () => {
    expect(makeKey(shannon)).toBe("shannon1948mathematical");
    expect(makeKey(shannon, ["shannon1948mathematical"])).toBe("shannon1948mathematicala");
    expect(missingFields({ kind: "article", title: "x" })).toEqual(["Authors", "Journal", "Year"]);
    expect(missingFields({ kind: "website", title: "x", url: "u", accessed: "2024-01-01" })).toEqual(["Authors or Organisation"]);
  });
});
