import { describe, expect, it } from "vitest";
import { diffRows } from "@/components/editor/diff-view";

describe("diffRows", () => {
  it("marks added and removed lines with their line numbers", () => {
    const { rows, added, removed } = diffRows("a\nb\nc\n", "a\nB\nc\nd\n");
    expect(added).toBe(2);
    expect(removed).toBe(1);
    const flat = rows.filter((r) => r.type !== "fold") as { type: string; text: string; oldNo: number | null; newNo: number | null }[];
    expect(flat.find((r) => r.type === "del")).toMatchObject({ text: "b", oldNo: 2, newNo: null });
    expect(flat.filter((r) => r.type === "add").map((r) => r.text)).toEqual(["B", "d"]);
  });

  it("folds long unchanged stretches but keeps 3 lines of context", () => {
    const before = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n");
    const after = before.replace("line 20", "line twenty");
    const { rows } = diffRows(before, after);
    const folds = rows.filter((r) => r.type === "fold");
    expect(folds).toHaveLength(2);
    const visible = rows.filter((r) => r.type === "same").map((r) => ("text" in r ? r.text : ""));
    expect(visible).toEqual(["line 17", "line 18", "line 19", "line 21", "line 22", "line 23"]);
  });

  it("reports no changes for identical text", () => {
    const { added, removed } = diffRows("same\n", "same\n");
    expect(added + removed).toBe(0);
  });
});
