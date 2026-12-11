import type { Metadata } from "next";
import Link from "next/link";
import { SignInForm } from "@/components/auth-forms";
import { Alert, Card } from "@/components/ui";
import { safeNextPath } from "@/lib/security/safe-redirect";
import { AuthHeading } from "../heading";

export const metadata: Metadata = { title: "Sign in" };

const NOTICES: Record<string, string> = {
  "signed-out": "You're signed out.",
  "session-ended": "Your session ended. Please sign in again.",
};

export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  const params = await searchParams;
  const next = safeNextPath(params.next);
  const notice = typeof params.notice === "string" ? NOTICES[params.notice] : undefined;

  return (
    <Card>
      <AuthHeading title="Welcome back">Sign in to your LATO studio.</AuthHeading>
      {notice ? (
        <div className="mb-5">
          <Alert tone="success">{notice}</Alert>
        </div>
      ) : null}
      <SignInForm next={next} />
      <p className="mt-6 text-center text-sm text-muted">
        New to LATO?{" "}
        <Link href="/sign-up" className="font-semibold text-accent hover:underline">
          Create an account
        </Link>
      </p>
    </Card>
  );
}
