/**
 * Returns a same-site path to send the user to after sign-in, or the
 * fallback. Blocks open redirects such as "//evil.com", "/\\evil.com",
 * "https://evil.com" and control characters.
 */
export function safeNextPath(raw: unknown, fallback = "/projects"): string {
  if (typeof raw !== "string") return fallback;
  const value = raw.trim();
  if (value.length === 0 || value.length > 512) return fallback;
  if (!value.startsWith("/")) return fallback;
  if (value.startsWith("//") || value.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return fallback;
  try {
    const parsed = new URL(value, "http://lato.invalid");
    if (parsed.origin !== "http://lato.invalid") return fallback;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}
