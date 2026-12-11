import type { Metadata } from "next";
import Link from "next/link";
import { SubmitButton } from "@/components/submit-button";
import { Alert, buttonStyles } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { invitePreview } from "@/lib/data/collab";
import { allowAttempt } from "@/lib/security/rate-limit";
import { joinProject } from "./actions";

// The token is in the address: never send it on to other sites.
export const metadata: Metadata = { title: "Join a project", referrer: "no-referrer" };

const TOKEN = /^[A-Za-z0-9_-]{43,86}$/;
const ROLE_TEXT: Record<string, string> = {
  editor: "edit the files",
  commenter: "read, add notes and suggest changes",
  viewer: "read the files and the PDF",
};
const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });

export default async function JoinPage({ params, searchParams }: PageProps<"/join/[token]">) {
  const { token } = await params;
  const { error } = await searchParams;
  const { supabase, user } = await requireUser();

  const okToken = TOKEN.test(token);
  const allowed = okToken && (await allowAttempt([{ key: `join-preview:user:${user.id}`, max: 60, windowSeconds: 600 }]));
  const preview = allowed ? await invitePreview(supabase, token) : null;

  let problem: string | null = null;
  if (!allowed && okToken) problem = "Too many tries. Wait a few minutes and open the link again.";
  else if (!preview) problem = "This invite link isn't valid. Ask the project owner for a new one.";
  else if (preview.status === "expired") problem = "This invite link has expired. Ask the project owner for a new one.";
  else if (preview.status === "revoked") problem = "The project owner has turned this link off.";
  else if (preview.status === "used") problem = "This invite has already been used.";
  else if (preview.status === "wrong_account")
    problem = `This invite was sent to a different email address. You're signed in as ${user.email ?? "another account"}; sign in with the invited address to join.`;
  if (error === "account") problem = "This invite is for a different email address.";
  if (error === "invalid" && !problem) problem = "This invite can't be used any more.";
  if (error === "slow") problem = "Too many tries. Wait a few minutes, then try again.";

  return (
    <div className="mx-auto max-w-lg">
      <div className="rounded-3xl glass border border-white/60 p-8 ring-1 ring-line/60 shadow-lg shadow-ink-soft/[0.06]">
        <p className="text-xs font-semibold uppercase tracking-[0.14em] text-accent">Invitation</p>
        {preview && !problem ? (
          <>
            <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight">{preview.projectName}</h1>
            <p className="mt-3 text-muted">
              {preview.invitedBy} invited you as <strong className="text-ink">{preview.role}</strong>: you&apos;ll be able
              to {ROLE_TEXT[preview.role] ?? "open the project"}.
            </p>
            {preview.accessExpires ? (
              <p className="mt-2 text-sm text-muted">Your access ends on {when.format(new Date(preview.expiresAt))}.</p>
            ) : (
              <p className="mt-2 text-sm text-muted">Use this link before {when.format(new Date(preview.expiresAt))}.</p>
            )}
            <form action={joinProject} className="mt-6 flex gap-3">
              <input type="hidden" name="token" value={token} />
              <SubmitButton pendingText="Joining…">Join project</SubmitButton>
              <Link href="/projects" className={buttonStyles.ghost}>
                Not now
              </Link>
            </form>
          </>
        ) : (
          <>
            <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight">Can&apos;t join</h1>
            <div className="mt-4">
              <Alert tone="error">{problem}</Alert>
            </div>
            <Link href="/projects" className={`${buttonStyles.ghost} mt-6`}>
              Back to projects
            </Link>
          </>
        )}
      </div>
    </div>
  );
}
