"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { siteUrl } from "@/lib/env";
import { type FormState, text } from "@/lib/form-state";
import { emailSchema, displayNameSchema, passwordInput, totpCodeSchema } from "@/lib/validation";
import { breachCount, passwordProblems } from "@/lib/security/password";
import { allowAttempt } from "@/lib/security/rate-limit";
import { requestMeta } from "@/lib/security/request-meta";
import { safeNextPath } from "@/lib/security/safe-redirect";
import { logActivity } from "@/lib/activity";

const TOO_MANY = "Too many attempts. Please wait a few minutes and try again.";
const GENERIC = "Something went wrong on our side. Please try again.";

// ---------------------------------------------------------------------------
// Sign in
// ---------------------------------------------------------------------------

export async function signIn(_prev: FormState, form: FormData): Promise<FormState> {
  const rawEmail = text(form, "email", 300);
  const password = text(form, "password", 200);
  const next = safeNextPath(text(form, "next", 600));
  const values = { email: rawEmail };

  const email = emailSchema.safeParse(rawEmail);
  const pw = passwordInput.safeParse(password);
  if (!email.success || !pw.success) {
    return {
      values,
      fieldErrors: {
        email: email.success ? undefined : email.error.issues[0]?.message,
        password: pw.success ? undefined : pw.error.issues[0]?.message,
      },
    };
  }

  const { ip } = await requestMeta();
  const allowed = await allowAttempt([
    { key: `signin:ip:${ip}`, max: 30, windowSeconds: 15 * 60 },
    { key: `signin:acct:${email.data}`, max: 8, windowSeconds: 15 * 60 },
  ]);
  if (!allowed) return { values, error: TOO_MANY };

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email: email.data, password: pw.data });

  if (error) {
    if (error.code === "email_not_confirmed") {
      return { values, error: "Please confirm your email first. Check your inbox for the link." };
    }
    if (error.status === 429) return { values, error: TOO_MANY };
    if (error.code === "invalid_credentials" || error.status === 400) {
      // Same message whether the account exists or not.
      return { values, error: "That email and password don't match an account." };
    }
    console.error("[sign-in] auth error", error.code ?? error.status);
    return { values, error: GENERIC };
  }

  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2") {
    redirect(`/two-step?next=${encodeURIComponent(next)}`);
  }

  await logActivity(supabase, "signed_in");
  redirect(next);
}

// ---------------------------------------------------------------------------
// Sign up
// ---------------------------------------------------------------------------

export async function signUp(_prev: FormState, form: FormData): Promise<FormState> {
  const rawEmail = text(form, "email", 300);
  const rawName = text(form, "displayName", 200);
  const password = text(form, "password", 200);
  const confirm = text(form, "confirm", 200);
  const values = { email: rawEmail, displayName: rawName };

  const email = emailSchema.safeParse(rawEmail);
  const name = displayNameSchema.safeParse(rawName);
  const fieldErrors: Record<string, string | undefined> = {
    email: email.success ? undefined : email.error.issues[0]?.message,
    displayName: name.success ? undefined : name.error.issues[0]?.message,
  };
  const problems = passwordProblems(password, email.success ? email.data : undefined);
  if (problems.length) fieldErrors.password = problems[0];
  if (!fieldErrors.password && password !== confirm) fieldErrors.confirm = "The passwords don't match.";
  if (Object.values(fieldErrors).some(Boolean)) return { values, fieldErrors };

  const { ip } = await requestMeta();
  const allowed = await allowAttempt([
    { key: `signup:ip:${ip}`, max: 5, windowSeconds: 60 * 60 },
    { key: `signup:acct:${email.data}`, max: 3, windowSeconds: 60 * 60 },
  ]);
  if (!allowed) return { values, error: TOO_MANY };

  const breaches = await breachCount(password);
  if (breaches && breaches > 0) {
    return {
      values,
      fieldErrors: {
        password: "This password has appeared in a known data breach. Please choose a different one.",
      },
    };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    email: email.data!,
    password,
    options: {
      data: { display_name: name.data },
      emailRedirectTo: `${siteUrl()}/auth/confirm?next=/projects`,
    },
  });

  if (error) {
    if (error.status === 429) return { values, error: TOO_MANY };
    if (error.code === "weak_password") {
      return { values, fieldErrors: { password: "Choose a stronger password." } };
    }
    if (error.code === "user_already_exists" || error.code === "email_exists") {
      // Don't reveal that the account exists: behave like a normal sign-up.
      redirect("/check-email?reason=signup");
    }
    console.error("[sign-up] auth error", error.code ?? error.status);
    return { values, error: GENERIC };
  }

  // If email confirmation is off in Supabase, the user is signed in already.
  if (data.session) {
    await logActivity(supabase, "signed_up");
    redirect("/projects");
  }
  redirect("/check-email?reason=signup");
}

// ---------------------------------------------------------------------------
// Forgot password
// ---------------------------------------------------------------------------

export async function requestPasswordReset(_prev: FormState, form: FormData): Promise<FormState> {
  const rawEmail = text(form, "email", 300);
  const email = emailSchema.safeParse(rawEmail);
  if (!email.success) {
    return { values: { email: rawEmail }, fieldErrors: { email: email.error.issues[0]?.message } };
  }

  const { ip } = await requestMeta();
  const allowed = await allowAttempt([
    { key: `reset:ip:${ip}`, max: 5, windowSeconds: 60 * 60 },
    { key: `reset:acct:${email.data}`, max: 3, windowSeconds: 60 * 60 },
  ]);
  if (!allowed) return { values: { email: rawEmail }, error: TOO_MANY };

  const supabase = await createClient();
  const { error } = await supabase.auth.resetPasswordForEmail(email.data, {
    redirectTo: `${siteUrl()}/auth/confirm?next=/reset-password`,
  });
  if (error && error.status !== 429) console.error("[reset] auth error", error.code ?? error.status);

  // Always the same answer, so the form can't be used to find accounts.
  redirect("/check-email?reason=reset");
}

// ---------------------------------------------------------------------------
// Two-step code at sign-in
// ---------------------------------------------------------------------------

export async function verifyTwoStep(_prev: FormState, form: FormData): Promise<FormState> {
  const code = totpCodeSchema.safeParse(text(form, "code", 20));
  const next = safeNextPath(text(form, "next", 600));
  if (!code.success) return { fieldErrors: { code: code.error.issues[0]?.message } };

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) redirect("/sign-in");

  const allowed = await allowAttempt([
    { key: `mfa:user:${userData.user.id}`, max: 6, windowSeconds: 5 * 60 },
  ]);
  if (!allowed) return { error: TOO_MANY };

  const { data: factors } = await supabase.auth.mfa.listFactors();
  const factor = factors?.totp?.find((f) => f.status === "verified");
  if (!factor) redirect(next);

  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: code.data });
  if (error) {
    if (error.status === 429) return { error: TOO_MANY };
    return { fieldErrors: { code: "That code didn't work. Codes change every 30 seconds; try the current one." } };
  }

  await logActivity(supabase, "mfa_verified");
  await logActivity(supabase, "signed_in", { two_step: true });
  redirect(next);
}

// ---------------------------------------------------------------------------
// Set a new password after following a reset link
// ---------------------------------------------------------------------------

export async function setNewPassword(_prev: FormState, form: FormData): Promise<FormState> {
  const password = text(form, "password", 200);
  const confirm = text(form, "confirm", 200);

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) redirect("/sign-in");

  const problems = passwordProblems(password, userData.user.email ?? undefined);
  if (problems.length) return { fieldErrors: { password: problems[0] } };
  if (password !== confirm) return { fieldErrors: { confirm: "The passwords don't match." } };

  const breaches = await breachCount(password);
  if (breaches && breaches > 0) {
    return {
      fieldErrors: {
        password: "This password has appeared in a known data breach. Please choose a different one.",
      },
    };
  }

  const { error } = await supabase.auth.updateUser({ password });
  if (error) {
    if (error.code === "same_password") {
      return { fieldErrors: { password: "Choose a password you haven't used here before." } };
    }
    if (error.code === "insufficient_aal") {
      redirect("/two-step?next=/reset-password");
    }
    console.error("[reset] update error", error.code ?? error.status);
    return { error: GENERIC };
  }

  await logActivity(supabase, "password_reset");
  // Close every other session, in case the reset was needed because of a leak.
  await supabase.auth.signOut({ scope: "others" });
  redirect("/projects?notice=password-reset");
}

// ---------------------------------------------------------------------------
// Sign out
// ---------------------------------------------------------------------------

export async function signOut() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (data.user) await logActivity(supabase, "signed_out");
  await supabase.auth.signOut({ scope: "local" });
  redirect("/sign-in?notice=signed-out");
}
