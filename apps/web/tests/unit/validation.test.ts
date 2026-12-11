import { describe, expect, it } from "vitest";
import { displayNameSchema, emailSchema, projectNameSchema, totpCodeSchema } from "@/lib/validation";

describe("validation", () => {
  it("normalises emails", () => {
    expect(emailSchema.parse("  Devan@Example.COM ")).toBe("devan@example.com");
    expect(emailSchema.safeParse("not-an-email").success).toBe(false);
  });
  it("blocks markup in names", () => {
    expect(displayNameSchema.safeParse("<script>").success).toBe(false);
    expect(displayNameSchema.parse("  Ada Lovelace ")).toBe("Ada Lovelace");
  });
  it("limits project names", () => {
    expect(projectNameSchema.safeParse("").success).toBe(false);
    expect(projectNameSchema.safeParse("x".repeat(121)).success).toBe(false);
    expect(projectNameSchema.parse(" Thesis ")).toBe("Thesis");
  });
  it("accepts only 6-digit codes", () => {
    expect(totpCodeSchema.safeParse("123456").success).toBe(true);
    expect(totpCodeSchema.safeParse("12345a").success).toBe(false);
  });
});
