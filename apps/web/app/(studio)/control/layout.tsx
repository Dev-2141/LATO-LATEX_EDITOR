import { notFound } from "next/navigation";
import Link from "next/link";
import { Alert, buttonStyles } from "@/components/ui";
import { ControlTabs } from "@/components/control/tabs";
import { requireUser } from "@/lib/auth";
import { controlAccess } from "@/lib/control";

export const dynamic = "force-dynamic";

export default async function ControlLayout({ children }: { children: React.ReactNode }) {
  const { supabase, user } = await requireUser();
  const access = await controlAccess(supabase, user);
  // Non-admins get an ordinary "not found": the page doesn't reveal itself.
  if (access === "closed") notFound();
  return (
    <div>
      <h1 className="font-display text-4xl font-semibold tracking-tight">Control room</h1>
      <p className="mt-1 text-muted">People, quotas, build health and the audit log.</p>
      {access === "needs-2fa" ? (
        <div className="mt-8 max-w-xl space-y-4">
          <Alert tone="info">
            The Control room needs 2-step sign-in. Turn it on in Settings, then sign out and back in with your code.
          </Alert>
          <Link href="/settings" className={buttonStyles.primary}>
            Open Settings
          </Link>
        </div>
      ) : (
        <>
          <ControlTabs />
          <div className="mt-6">{children}</div>
        </>
      )}
    </div>
  );
}
