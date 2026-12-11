import { describe, expect, it } from "vitest";
import { bibKeys } from "@/lib/tex/bib-keys";

describe("bibKeys", () => {
  it("finds keys and titles", () => {
    const keys = bibKeys(`@book{knuth1984, title = {The {\\TeX}book}, year=1984}\n@Article{ shannon48 ,\n title="A mathematical theory"}`);
    expect(keys.map((k) => k.key)).toEqual(["knuth1984", "shannon48"]);
    expect(keys[1].detail).toBe("A mathematical theory");
  });
  it("skips @string, @comment, @preamble and duplicates", () => {
    const keys = bibKeys(`@string{x = "y"} @comment{a, b} @preamble{"z"} @misc{k1, title={A}} @misc{k1, title={B}}`);
    expect(keys.map((k) => k.key)).toEqual(["k1"]);
  });
  it("copes with junk", () => {
    expect(bibKeys("not a bib file {{{ @ @@ @misc{")).toEqual([]);
  });
});
