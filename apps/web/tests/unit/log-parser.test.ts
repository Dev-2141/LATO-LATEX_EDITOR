import { describe, expect, it } from "vitest";
import { parseTexLog, summarise } from "@/lib/tex/log-parser";

const LOG = String.raw`This is pdfTeX, Version 3.141592653-2.6-1.40.25 (TeX Live 2023/Debian) (preloaded format=pdflatex)
(./main.tex
LaTeX2e <2023-11-01> patch level 1
./main.tex:7: Undefined control sequence.
l.7 \sectoin
            {Intro}
./main.tex:12: Missing $ inserted.
<inserted text>
                $
l.12 x_
       1 is a variable
./main.tex:20: LaTeX Error: Environment itemise undefined.

LaTeX Warning: Reference ` + "`fig:one'" + String.raw` on page 1 undefined on input line 15.

Package natbib Warning: Citation ` + "`knuth84'" + String.raw` on page 1 undefined on input line 16.

Overfull \hbox (12.5pt too wide) in paragraph at lines 22--24
[]\OT1/cmr/m/n/10 averyveryverylongwordthatdoesnotbreak

Underfull \vbox (badness 10000) has occurred while \output is active []

LaTeX Warning: There were undefined references.

! Emergency stop.
<*> main.tex

*** (job aborted, no legal \end found)
`;

describe("parseTexLog", () => {
  const issues = parseTexLog(LOG, "main.tex");

  it("finds file:line errors with readable hints", () => {
    const undef = issues.find((i) => i.message.startsWith("Undefined control sequence"));
    expect(undef).toMatchObject({ level: "error", file: "main.tex", line: 7 });
    expect(undef?.hint).toMatch(/isn't defined/);

    const math = issues.find((i) => i.message.startsWith("Missing $"));
    expect(math).toMatchObject({ level: "error", line: 12 });
    expect(math?.hint).toMatch(/Maths symbols/);

    const env = issues.find((i) => i.message.includes("itemise"));
    expect(env).toMatchObject({ level: "error", line: 20, message: "Environment itemise undefined." });
  });

  it("reads warnings with their input line", () => {
    const ref = issues.find((i) => i.message.includes("fig:one"));
    expect(ref).toMatchObject({ level: "warning", line: 15 });
    const cite = issues.find((i) => i.message.startsWith("natbib:"));
    expect(cite).toMatchObject({ level: "warning", line: 16 });
    expect(cite?.hint).toMatch(/citation key/);
  });

  it("reports overfull boxes as layout notes", () => {
    const box = issues.find((i) => i.level === "info");
    expect(box).toMatchObject({ line: 22 });
    expect(box?.message).toMatch(/sticks out past the margin/);
  });

  it("puts errors first and counts them", () => {
    expect(issues[0].level).toBe("error");
    const s = summarise(issues);
    expect(s.errors).toBe(4);
    expect(s.warnings).toBe(3);
    expect(s.info).toBe(1);
  });

  it("handles an empty log", () => {
    expect(parseTexLog("")).toEqual([]);
  });

  it("caps the number of issues", () => {
    const many = Array.from({ length: 500 }, (_, i) => `./main.tex:${i + 1}: Undefined control sequence.`).join("\n");
    expect(parseTexLog(many, "main.tex", 50)).toHaveLength(50);
  });
});
