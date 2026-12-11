import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

describe("collab tickets", () => {
  it("tickets made by the web app are accepted by the collab service, and only with the same secret", async () => {
    const { signTicket, colorSlot } = await import("@/lib/collab/ticket");
    // The collab service's own checker (resolved at run time: the web app's image doesn't include it).
    const checker = new URL("../../../collab/ticket.mjs", import.meta.url).href;
    const { verifyTicket } = (await import(/* @vite-ignore */ checker)) as {
      verifyTicket(token: string, secret: string): { user: string; role: string; name: string; color: number } | null;
    };
    const secret = "s".repeat(64);
    const token = signTicket(secret, {
      userId: "11111111-1111-4111-8111-111111111111",
      name: "Asha",
      projectId: "22222222-2222-4222-8222-222222222222",
      file: "33333333-3333-4333-8333-333333333333",
      gen: "44444444-4444-4444-8444-444444444444",
      role: "commenter",
    });
    const t = verifyTicket(token, secret);
    expect(t).toMatchObject({ user: "11111111-1111-4111-8111-111111111111", role: "commenter", name: "Asha" });
    expect(t?.color).toBe(colorSlot("11111111-1111-4111-8111-111111111111"));
    expect(verifyTicket(token, "x".repeat(64))).toBeNull();
  });
});
