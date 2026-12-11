"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import {
  requestPasswordReset,
  setNewPassword,
  signIn,
  signUp,
  verifyTwoStep,
} from "@/app/(auth)/actions";
import { emptyState } from "@/lib/form-state";
import { PASSWORD_MIN } from "@/lib/security/password";
import { SubmitButton } from "./submit-button";
import { Alert, Field, buttonStyles } from "./ui";

export function SignInForm({ next }: { next: string }) {
  const [state, action] = useActionState(signIn, emptyState);
  return (
    <form action={action} className="space-y-5" noValidate>
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      <input type="hidden" name="next" value={next} />
      <Field
        id="email"
        name="email"
        type="email"
        label="Email"
        autoComplete="email"
        required
        defaultValue={state.values?.email}
        error={state.fieldErrors?.email}
      />
      <div className="space-y-1.5">
        <Field
          id="password"
          name="password"
          type="password"
          label="Password"
          autoComplete="current-password"
          required
          error={state.fieldErrors?.password}
        />
        <div className="text-right">
          <Link href="/forgot-password" className="text-xs font-medium text-muted hover:text-ink">
            Forgot your password?
          </Link>
        </div>
      </div>
      <SubmitButton className="w-full" pendingText="Signing in…">
        Sign in
      </SubmitButton>
    </form>
  );
}

function strength(pw: string): { score: number; label: string } {
  if (!pw) return { score: 0, label: "" };
  let score = 0;
  if (pw.length >= PASSWORD_MIN) score++;
  if (pw.length >= 14) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) score++;
  if (pw.length < PASSWORD_MIN) score = Math.min(score, 1);
  return { score, label: ["Too short", "Weak", "Fair", "Good", "Strong"][score] ?? "" };
}

const meterColours = ["bg-danger", "bg-danger", "bg-accent", "bg-ok", "bg-ok"];

function PasswordPair({
  fieldErrors,
  autoComplete = "new-password",
  label = "Password",
}: {
  fieldErrors?: Partial<Record<string, string>>;
  autoComplete?: string;
  label?: string;
}) {
  const [pw, setPw] = useState("");
  const s = strength(pw);
  return (
    <>
      <div className="space-y-2">
        <Field
          id="password"
          name="password"
          type="password"
          label={label}
          autoComplete={autoComplete}
          required
          minLength={PASSWORD_MIN}
          value={pw}
          onChange={(e) => setPw(e.target.value)}
          hint={`At least ${PASSWORD_MIN} characters. A short phrase of 3 or 4 words works well.`}
          error={fieldErrors?.password}
        />
        {pw ? (
          <div className="flex items-center gap-3" aria-live="polite">
            <div className="flex flex-1 gap-1" aria-hidden="true">
              {[1, 2, 3, 4].map((i) => (
                <span
                  key={i}
                  className={`h-1.5 flex-1 rounded-full ${i <= Math.max(s.score, 1) ? meterColours[s.score] : "bg-line"}`}
                />
              ))}
            </div>
            <span className="w-16 text-right text-xs text-muted">{s.label}</span>
          </div>
        ) : null}
      </div>
      <Field
        id="confirm"
        name="confirm"
        type="password"
        label="Repeat password"
        autoComplete={autoComplete}
        required
        error={fieldErrors?.confirm}
      />
    </>
  );
}

export function SignUpForm() {
  const [state, action] = useActionState(signUp, emptyState);
  return (
    <form action={action} className="space-y-5" noValidate>
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      <Field
        id="displayName"
        name="displayName"
        label="Your name"
        autoComplete="name"
        required
        maxLength={80}
        defaultValue={state.values?.displayName}
        error={state.fieldErrors?.displayName}
      />
      <Field
        id="email"
        name="email"
        type="email"
        label="Email"
        autoComplete="email"
        required
        defaultValue={state.values?.email}
        error={state.fieldErrors?.email}
      />
      <PasswordPair fieldErrors={state.fieldErrors} />
      <SubmitButton className="w-full" variant="accent" pendingText="Creating your account…">
        Create account
      </SubmitButton>
      <p className="text-xs leading-relaxed text-muted">
        We check new passwords against known data breaches without ever sending the password itself.
      </p>
    </form>
  );
}

export function ForgotPasswordForm() {
  const [state, action] = useActionState(requestPasswordReset, emptyState);
  return (
    <form action={action} className="space-y-5" noValidate>
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      <Field
        id="email"
        name="email"
        type="email"
        label="Email"
        autoComplete="email"
        required
        defaultValue={state.values?.email}
        error={state.fieldErrors?.email}
      />
      <SubmitButton className="w-full" pendingText="Sending…">
        Email me a reset link
      </SubmitButton>
    </form>
  );
}

export function ResetPasswordForm() {
  const [state, action] = useActionState(setNewPassword, emptyState);
  return (
    <form action={action} className="space-y-5" noValidate>
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      <PasswordPair fieldErrors={state.fieldErrors} label="New password" />
      <SubmitButton className="w-full" pendingText="Saving…">
        Save new password
      </SubmitButton>
    </form>
  );
}

export function TwoStepForm({ next }: { next: string }) {
  const [state, action] = useActionState(verifyTwoStep, emptyState);
  return (
    <form action={action} className="space-y-5" noValidate>
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      <input type="hidden" name="next" value={next} />
      <Field
        id="code"
        name="code"
        label="6-digit code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d{6}"
        maxLength={6}
        required
        autoFocus
        className="tracking-[0.5em]"
        error={state.fieldErrors?.code}
      />
      <SubmitButton className="w-full" pendingText="Checking…">
        Verify
      </SubmitButton>
    </form>
  );
}

export { buttonStyles };
