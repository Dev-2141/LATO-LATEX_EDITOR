export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

/** Local rules: length plus a small list of the most common passwords. */
export function passwordProblems(password: string, email?: string): string[] {
  const problems: string[] = [];
  if (password.length < PASSWORD_MIN) problems.push(`Use at least ${PASSWORD_MIN} characters.`);
  if (password.length > PASSWORD_MAX) problems.push(`Use at most ${PASSWORD_MAX} characters.`);
  const lower = password.toLowerCase();
  if (COMMON.has(lower)) problems.push("That password is too common.");
  if (/^(.)\1+$/.test(password)) problems.push("Avoid repeating a single character.");
  if (email) {
    const local = email.split("@")[0]?.toLowerCase() ?? "";
    if (local.length >= 4 && lower.includes(local)) problems.push("Don't include your email in the password.");
  }
  return problems;
}

const COMMON = new Set([
  "password", "password1", "password12", "password123", "password1234",
  "1234567890", "12345678910", "qwertyuiop", "qwerty1234", "1q2w3e4r5t",
  "iloveyou12", "letmein123", "welcome123", "admin12345", "abc1234567",
  "0123456789", "9876543210", "1111111111", "passw0rd12", "football12",
]);

/**
 * Checks the password against the Have I Been Pwned breach corpus using
 * k-anonymity: only the first 5 characters of the SHA-1 hash leave the
 * server, never the password. Returns the breach count, or null when the
 * service can't be reached (the caller then relies on the local rules).
 */
export async function breachCount(
  password: string,
  fetchImpl: typeof fetch = fetch,
): Promise<number | null> {
  try {
    const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(password));
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
    const prefix = hex.slice(0, 5);
    const suffix = hex.slice(5);
    const res = await fetchImpl(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { "Add-Padding": "true", "User-Agent": "LATO-password-check" },
      signal: AbortSignal.timeout(2500),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = await res.text();
    for (const line of body.split("\n")) {
      const [hash, count] = line.trim().split(":");
      if (hash === suffix) return Number.parseInt(count ?? "0", 10) || 0;
    }
    return 0;
  } catch {
    return null;
  }
}
