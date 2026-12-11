import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/logo";
import { Card, buttonStyles } from "@/components/ui";

export const metadata: Metadata = { title: "Link didn't work" };

export default function AuthErrorPage() {
  return (
    <main className="ruled flex min-h-screen items-center justify-center px-5">
      <div className="w-full max-w-md space-y-8">
        <Logo />
        <Card>
          <h1 className="font-display text-3xl font-semibold">That link didn&apos;t work</h1>
          <p className="mt-3 text-muted">
            Email links work once, expire after an hour, and must be opened in the same browser you used to
            ask for them. Please request a new one.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link href="/sign-in" className={buttonStyles.primary}>
              Sign in
            </Link>
            <Link href="/forgot-password" className={buttonStyles.ghost}>
              Reset password
            </Link>
          </div>
        </Card>
      </div>
    </main>
  );
}
