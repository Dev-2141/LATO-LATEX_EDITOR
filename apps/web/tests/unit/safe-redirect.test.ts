import { describe, expect, it } from "vitest";
import { safeNextPath } from "@/lib/security/safe-redirect";

describe("safeNextPath", () => {
  it("keeps same-site paths", () => {
    expect(safeNextPath("/projects")).toBe("/projects");
    expect(safeNextPath("/settings?tab=2#x")).toBe("/settings?tab=2#x");
  });

  it.each([
    "//evil.com",
    "//evil.com/projects",
    "/\\evil.com",
    "https://evil.com",
    "http:/evil.com",
    "javascript:alert(1)",
    "evil.com",
    "/\u0000x",
    "/a\nb",
    "/a\\b",
    "",
    " ",
    "/" + "a".repeat(600),
  ])("rejects %j", (value) => {
    expect(safeNextPath(value)).toBe("/projects");
  });

  it("rejects non-strings", () => {
    expect(safeNextPath(undefined)).toBe("/projects");
    expect(safeNextPath(["/a"])).toBe("/projects");
    expect(safeNextPath(42, "/home")).toBe("/home");
  });

  it("normalises dot segments without leaving the site", () => {
    expect(safeNextPath("/../../etc")).toBe("/etc");
  });
});
