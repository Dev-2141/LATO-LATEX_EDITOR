import type { Metadata } from "next";
import Link from "next/link";
import { Card } from "@/components/ui";
import { AuthHeading } from "../heading";

export const metadata: Metadata = { title: "Check your email" };

export default async function CheckEmailPage({ searchParams }: PageProps<"/check-email">) {
  const { reason } = await searchParams;
  const isReset = reason === "reset";
  return (
    <Card>
      <div className="mb-6 flex h-12 w-12 items-center justify-center rounded-full bg-accent-wash text-accent">
        <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="m3.5 6.5 8.5 6 8.5-6" />
        </svg>
      </div>
      <AuthHeading title="Check your email">
        {isReset
          ? "If an account uses that address, a link to reset the password is on its way."
          : "If that address can be used, a link to confirm your account is on its way."}
      </AuthHeading>
      <ul className="space-y-2 text-sm text-muted">
        <li>Open the link in this same browser.</li>
        <li>The link works once and expires after an hour.</li>
        <li>Nothing after a few minutes? Check your spam folder.</li>
      </ul>
      <p className="mt-6 text-sm">
        <Link href="/sign-in" className="font-semibold text-accent hover:underline">
          Back to sign in
        </Link>
      </p>
    </Card>
  );
}
