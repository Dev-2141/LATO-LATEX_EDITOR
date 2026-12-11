import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { TwoStepForm } from "@/components/auth-forms";
import { Card, buttonStyles } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { signOut } from "../actions";
import { safeNextPath } from "@/lib/security/safe-redirect";
import { AuthHeading } from "../heading";

export const metadata: Metadata = { title: "2-step sign-in" };

export default async function TwoStepPage({ searchParams }: PageProps<"/two-step">) {
  const { mfaPending } = await requireUser(true);
  const next = safeNextPath((await searchParams).next);
  if (!mfaPending) redirect(next);

  return (
    <Card>
      <AuthHeading title="Enter your code">
        Open your authenticator app and enter the 6-digit code for LATO.
      </AuthHeading>
      <TwoStepForm next={next} />
      <form action={signOut} className="mt-6 text-center">
        <button type="submit" className={`${buttonStyles.link} text-sm`}>
          Use a different account
        </button>
      </form>
    </Card>
  );
}
