import type { Metadata } from "next";
import { ResetPasswordForm } from "@/components/auth-forms";
import { Card } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { AuthHeading } from "../heading";

export const metadata: Metadata = { title: "Choose a new password" };

export default async function ResetPasswordPage() {
  const { user } = await requireUser();
  return (
    <Card>
      <AuthHeading title="Choose a new password">
        For <span className="font-medium text-ink">{user.email}</span>. Other devices will be signed out.
      </AuthHeading>
      <ResetPasswordForm />
    </Card>
  );
}
