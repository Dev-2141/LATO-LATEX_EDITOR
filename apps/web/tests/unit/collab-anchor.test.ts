import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { makeAnchor, resolveAnchor } from "@/lib/collab/client";

describe("note and suggestion anchors", () => {
  it("follow their text while others edit around it", () => {
    const doc = new Y.Doc();
    const t = doc.getText("content");
    t.insert(0, "Intro. The key result is here. End.");
    const from = t.toString().indexOf("key result");
    const anchor = makeAnchor(t, from, from + "key result".length);

    t.insert(0, "Title\n\n"); // before
    t.insert(t.toString().indexOf("End"), "More text. "); // after
    const r = resolveAnchor(t, anchor, t.length)!;
    expect(t.toString().slice(r.from, r.to)).toBe("key result");
  });

  it("does not grow when someone types right at its edges", () => {
    const doc = new Y.Doc();
    const t = doc.getText("content");
    t.insert(0, "aaa[bbb]ccc");
    const a = makeAnchor(t, 4, 7);
    t.insert(7, "X");
    t.insert(4, "Y");
    const r = resolveAnchor(t, a, t.length)!;
    const got = t.toString().slice(r.from, r.to);
    expect(got).toContain("bbb");
    expect(got).not.toContain("X");
  });

  it("survives a round trip through the database (base64 strings)", () => {
    const doc = new Y.Doc();
    const t = doc.getText("content");
    t.insert(0, "hello world");
    const a = JSON.parse(JSON.stringify(makeAnchor(t, 6, 11)));
    expect(a.from.length).toBeLessThanOrEqual(400);
    const r = resolveAnchor(t, a, t.length)!;
    expect(t.toString().slice(r.from, r.to)).toBe("world");
  });

  it("falls back to plain offsets without a live document", () => {
    const a = makeAnchor(null, 2, 5);
    expect(a).toEqual({ from: "abs:2", to: "abs:5" });
    expect(resolveAnchor(null, a, 10)).toEqual({ from: 2, to: 5 });
    expect(resolveAnchor(null, a, 3)).toBeNull();
    expect(resolveAnchor(null, { from: "garbage", to: "abs:1" }, 10)).toBeNull();
  });
});
