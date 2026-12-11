import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { safeNextPath } from "@/lib/security/safe-redirect";
import { logActivity } from "@/lib/activity";

const OTP_TYPES: EmailOtpType[] = ["signup", "invite", "magiclink", "recovery", "email_change", "email"];

/**
 * Landing point for links in Supabase emails (confirm sign-up, reset
 * password). Handles both link styles Supabase can send:
 *   ?code=...                      (PKCE, the default link)
 *   ?token_hash=...&type=...       (custom email template)
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;
  let next = safeNextPath(searchParams.get("next"));

  const supabase = await createClient();
  let ok = false;
  let isRecovery = next.startsWith("/reset-password");

  if (code && code.length <= 200) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    ok = !error;
  } else if (tokenHash && tokenHash.length <= 200 && type && OTP_TYPES.includes(type)) {
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    ok = !error;
    if (type === "recovery") isRecovery = true;
  }

  if (!ok) {
    return NextResponse.redirect(new URL("/auth/error", request.url));
  }

  if (isRecovery) {
    next = "/reset-password";
  } else {
    await logActivity(supabase, "signed_up");
  }

  return NextResponse.redirect(new URL(next, request.url));
}
