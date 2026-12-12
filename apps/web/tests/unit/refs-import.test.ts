import { describe, expect, it } from "vitest";
import { detectFormat, parseRis, readLibrary, splitBibtex } from "@/lib/bridges/refs-import";

// As exported by Zotero (RIS), lightly trimmed.
const RIS = `TY  - JOUR
TI  - A mathematical theory of communication
AU  - Shannon, C. E.
T2  - Bell System Technical Journal
J2  - Bell Syst. Tech. J.
VL  - 27
IS  - 3
SP  - 379
EP  - 423
PY  - 1948/07//
DO  - 10.1002/j.1538-7305.1948.tb01338.x
ER  - 

TY  - CONF
TI  - Fast decoding for short packets
AU  - Author, Ana
AU  - Builder, Ben
T2  - 2023 IEEE International Conference on
  Communications (ICC)
CY  - Rome, Italy
PY  - 2023
SP  - 1
EP  - 6
ER  - 

TY  - BOOK
TI  - Communication systems
AU  - Haykin, Simon
PB  - Wiley
CY  - New York
PY  - 2001
ER  - 
`;

const CSL = JSON.stringify([
  { id: "x", type: "article-journal", title: "Channel polarization", author: [{ family: "Arikan", given: "Erdal" }], "container-title": "IEEE Transactions on Information Theory", "container-title-short": "IEEE Trans. Inf. Theory", volume: 55, issue: 7, page: "3051-3073", issued: { "date-parts": [[2009, 7]] }, DOI: "10.1109/TIT.2009.2021379" },
  { id: "y", type: "webpage", title: "TeX Live", author: [{ literal: "TeX Users Group" }], URL: "https://tug.org/texlive/", accessed: { "date-parts": [[2025, 3, 15]] } },
  { id: "z", type: "book" },
]);

describe("reference-manager import", () => {
  it("detects the format", () => {
    expect(detectFormat(RIS)).toBe("ris");
    expect(detectFormat(CSL)).toBe("csl-json");
    expect(detectFormat("@article{a, title={x}}")).toBe("bibtex");
    expect(detectFormat("hello")).toBeNull();
  });

  it("reads RIS from Zotero, Mendeley or EndNote, wrapped lines included", () => {
    expect(parseRis(RIS)).toHaveLength(3);
    const { refs } = readLibrary(RIS);
    expect(refs.map((r) => r.key)).toEqual(["shannon1948mathematical", "author2023fast", "haykin2001communicatio"]);
    expect(refs[0].preview).toBe("C. E. Shannon, “A mathematical theory of communication,” Bell System Technical Journal, vol. 27, no. 3, pp. 379–423, Jul. 1948, doi: 10.1002/j.1538-7305.1948.tb01338.x.");
    expect(refs[1].preview).toContain("in 2023 IEEE International Conference on Communications (ICC), Rome, Italy, 2023, pp. 1–6.");
    expect(refs[2].bibtex).toContain("@book{haykin2001communicatio,");
  });

  it("reads CSL-JSON and counts items it can't use", () => {
    const { refs, unreadable } = readLibrary(CSL);
    expect(refs[0].preview).toBe("E. Arikan, “Channel polarization,” IEEE Trans. Inf. Theory, vol. 55, no. 7, pp. 3051–3073, Jul. 2009, doi: 10.1109/TIT.2009.2021379.");
    expect(refs[1].preview).toBe("TeX Users Group. TeX Live. Accessed: Mar. 15, 2025. [Online]. Available: https://tug.org/texlive/");
    expect(unreadable).toBe(1);
  });

  it("passes BibTeX through unchanged and leaves out keys the project already has", () => {
    const bib = `@string{ieee = "IEEE"}\n@article{keep, title={A {B} c}, author={X, Y}, year=2020}\n% comment\n@book(dup, title="T")\n`;
    expect(splitBibtex(bib).map((e) => e.type)).toEqual(["string", "article", "book"]);
    const { refs, duplicates } = readLibrary(bib, ["dup"]);
    expect(refs.map((r) => r.key)).toEqual(["keep"]);
    expect(refs[0].bibtex).toBe("@article{keep, title={A {B} c}, author={X, Y}, year=2020}\n");
    expect(duplicates).toEqual(["dup"]);
  });

  it("never reuses a key that's already taken", () => {
    const { refs } = readLibrary(RIS, ["shannon1948mathematical"]);
    expect(refs[0].key).toBe("shannon1948mathematicala");
  });
});
