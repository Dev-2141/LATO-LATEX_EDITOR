import { describe, expect, it, vi } from "vitest";
import { breachCount, passwordProblems, PASSWORD_MIN } from "@/lib/security/password";

describe("passwordProblems", () => {
  it("accepts a long passphrase", () => {
    expect(passwordProblems("copper lantern rides north")).toEqual([]);
  });
  it("rejects short passwords", () => {
    expect(passwordProblems("a".repeat(PASSWORD_MIN - 1))[0]).toMatch(/at least/);
  });
  it("rejects common passwords", () => {
    expect(passwordProblems("password123")).toContain("That password is too common.");
  });
  it("rejects repeated characters", () => {
    expect(passwordProblems("zzzzzzzzzzzz")).toContain("Avoid repeating a single character.");
  });
  it("rejects passwords containing the email name", () => {
    expect(passwordProblems("devan-rocks-2026", "devan@example.com")).toContain(
      "Don't include your email in the password.",
    );
  });
  it("rejects overly long passwords", () => {
    expect(passwordProblems("x".repeat(200)).some((p) => p.includes("at most"))).toBe(true);
  });
});

describe("breachCount (k-anonymity)", () => {
  // SHA-1("password") = 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8
  it("sends only the 5-character prefix and finds the suffix", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe("https://api.pwnedpasswords.com/range/5BAA6");
      return new Response("0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n1E4C9B93F3F0682250B6CF8331B7EE68FD8:3861493\r\n");
    });
    expect(await breachCount("password", fetchMock as unknown as typeof fetch)).toBe(3861493);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it("returns 0 when the suffix is absent", async () => {
    const fetchMock = vi.fn(async () => new Response("0018A45C4D1DEF81644B54AB7F969B88D65:1\n"));
    expect(await breachCount("password", fetchMock as unknown as typeof fetch)).toBe(0);
  });
  it("returns null when the service is down", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("offline");
    });
    expect(await breachCount("password", fetchMock as unknown as typeof fetch)).toBeNull();
  });
});
