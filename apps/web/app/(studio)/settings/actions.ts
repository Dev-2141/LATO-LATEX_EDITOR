"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { createIsolatedClient } from "@/lib/supabase/server";
import { type FormState, text } from "@/lib/form-state";
import { displayNameSchema, passwordInput, totpCodeSchema, uuidSchema } from "@/lib/validation";
import { breachCount, passwordProblems } from "@/lib/security/password";
import { allowAttempt } from "@/lib/security/rate-limit";
import { logActivity } from "@/lib/activity";

const TOO_MANY = "Too many attempts. Please wait a few minutes and try again.";

export async function updateProfile(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const raw = text(form, "displayName", 200);
  const name = displayNameSchema.safeParse(raw);
  if (!name.success) return { values: { displayName: raw }, fieldErrors: { displayName: name.error.issues[0]?.message } };

  const { error } = await supabase.from("profiles").update({ display_name: name.data }).eq("id", user.id);
  if (error) {
    console.error("[settings] profile update failed", error.code);
    return { values: { displayName: raw }, error: "Couldn't save your name. Please try again." };
  }
  await logActivity(supabase, "profile_updated");
  revalidatePath("/", "layout");
  return { success: "Saved." };
}

export async function changePassword(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const current = text(form, "current", 200);
  const password = text(form, "password", 200);
  const confirm = text(form, "confirm", 200);

  if (!passwordInput.safeParse(current).success) return { fieldErrors: { current: "Enter your current password." } };
  const problems = passwordProblems(password, user.email ?? undefined);
  if (problems.length) return { fieldErrors: { password: problems[0] } };
  if (password !== confirm) return { fieldErrors: { confirm: "The passwords don't match." } };
  if (password === current) return { fieldErrors: { password: "The new password must be different." } };

  if (!(await allowAttempt([{ key: `pwchange:user:${user.id}`, max: 5, windowSeconds: 15 * 60 }]))) {
    return { error: TOO_MANY };
  }

  // Prove the current password on a separate client, so the real session is untouched.
  const check = createIsolatedClient();
  const { error: checkError } = await check.auth.signInWithPassword({ email: user.email!, password: current });
  if (checkError) return { fieldErrors: { current: "That isn't your current password." } };
  await check.auth.signOut({ scope: "local" });

  const breaches = await breachCount(password);
  if (breaches && breaches > 0) {
    return { fieldErrors: { password: "This password has appeared in a known data breach. Please choose a different one." } };
  }

  const { error } = await supabase.auth.updateUser({ password });
  if (error) {
    if (error.code === "same_password") return { fieldErrors: { password: "The new password must be different." } };
    console.error("[settings] password update failed", error.code ?? error.status);
    return { error: "Couldn't change your password. Please try again." };
  }
  await logActivity(supabase, "password_changed");
  await supabase.auth.signOut({ scope: "others" });
  revalidatePath("/settings");
  return { success: "Password changed. Other devices were signed out." };
}

// --- 2-step sign-in (TOTP) -------------------------------------------------

export type EnrollState = FormState & { factorId?: string; qr?: string; secret?: string };

export async function startTotpEnrollment(): Promise<EnrollState> {
  const { supabase, user } = await requireUser();
  if (!(await allowAttempt([{ key: `mfa:enroll:${user.id}`, max: 10, windowSeconds: 60 * 60 }]))) {
    return { error: TOO_MANY };
  }
  // Clear half-finished set-ups so they don't pile up.
  const { data: factors } = await supabase.auth.mfa.listFactors();
  for (const f of factors?.all ?? []) {
    if (f.status === "unverified") await supabase.auth.mfa.unenroll({ factorId: f.id });
  }
  if (factors?.totp?.some((f) => f.status === "verified")) {
    return { error: "2-step sign-in is already on." };
  }
  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: "totp",
    friendlyName: `LATO ${new Date().toISOString().slice(0, 10)}`,
    issuer: "LATO",
  });
  if (error || !data) {
    console.error("[mfa] enroll failed", error?.code ?? error?.status);
    return { error: "Couldn't start 2-step set-up. Please try again." };
  }
  return { factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
}

export async function confirmTotpEnrollment(prev: EnrollState, form: FormData): Promise<EnrollState> {
  const { supabase, user } = await requireUser();
  const factorId = uuidSchema.safeParse(text(form, "factorId", 64));
  const code = totpCodeSchema.safeParse(text(form, "code", 20));
  if (!factorId.success) return { error: "Set-up expired. Please start again." };
  if (!code.success) return { ...prev, fieldErrors: { code: code.error.issues[0]?.message } };

  if (!(await allowAttempt([{ key: `mfa:user:${user.id}`, max: 6, windowSeconds: 5 * 60 }]))) {
    return { ...prev, error: TOO_MANY };
  }
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factorId.data, code: code.data });
  if (error) return { ...prev, fieldErrors: { code: "That code didn't work. Try the current code in your app." } };

  await logActivity(supabase, "mfa_enabled");
  revalidatePath("/settings");
  return { success: "2-step sign-in is on. You'll need a code from your app each time you sign in." };
}

export async function removeTotp(form: FormData) {
  const { supabase } = await requireUser();
  const factorId = uuidSchema.safeParse(text(form, "factorId", 64));
  if (!factorId.success) return;
  // Supabase only allows this from a session that already passed 2-step.
  const { error } = await supabase.auth.mfa.unenroll({ factorId: factorId.data });
  if (error) {
    console.error("[mfa] unenroll failed", error.code ?? error.status);
    redirect("/settings?notice=mfa-remove-failed");
  }
  await logActivity(supabase, "mfa_removed");
  // Drop the now-meaningless aal2 claim from the session token.
  await supabase.auth.refreshSession();
  revalidatePath("/settings");
  redirect("/settings?notice=mfa-removed");
}

export async function signOutOtherDevices() {
  const { supabase } = await requireUser();
  await supabase.auth.signOut({ scope: "others" });
  await logActivity(supabase, "signed_out_everywhere");
  redirect("/settings?notice=others-signed-out");
}
