import { DictionaryList } from "@/components/dictionary-list";
import { GitTokenList } from "@/components/git-token-list";
import type { Metadata } from "next";
import { ChangePasswordForm, ProfileForm, TwoStepSetup } from "@/components/settings-forms";
import { SubmitButton } from "@/components/submit-button";
import { Alert, buttonStyles } from "@/components/ui";
import { ACTIVITY_LABELS } from "@/lib/activity";
import { requireUser } from "@/lib/auth";
import { removeTotp, signOutOtherDevices } from "./actions";

export const metadata: Metadata = { title: "Settings" };

const NOTICES: Record<string, { tone: "success" | "error"; text: string }> = {
  "mfa-removed": { tone: "success", text: "2-step sign-in is off." },
  "mfa-remove-failed": { tone: "error", text: "Couldn't turn off 2-step sign-in. Sign in again with a code, then retry." },
  "others-signed-out": { tone: "success", text: "All your other devices are signed out." },
};

const when = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
  timeZoneName: "short",
});

function Section({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-6 border-t border-line py-8 md:grid-cols-[16rem_1fr]">
      <div>
        <h2 className="font-display text-xl font-semibold">{title}</h2>
        <p className="mt-1 text-sm text-muted">{description}</p>
      </div>
      <div className="max-w-xl">{children}</div>
    </section>
  );
}

export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const { notice } = await searchParams;
  const { supabase, user } = await requireUser();

  const [{ data: profile }, { data: factors }, { data: activity }, { data: words }, { data: tokens }] = await Promise.all([
    supabase.from("profiles").select("display_name").eq("id", user.id).maybeSingle(),
    supabase.auth.mfa.listFactors(),
    supabase.from("activity_log").select("id, action, ip, user_agent, created_at").order("created_at", { ascending: false }).limit(15),
    supabase.from("user_words").select("word").order("word").limit(5000),
    supabase.from("git_tokens").select("host, hint, created_at").order("host"),
  ]);
  const totp = factors?.totp?.find((f) => f.status === "verified");
  const n = typeof notice === "string" ? NOTICES[notice] : undefined;

  return (
    <div>
      <h1 className="font-display text-4xl font-semibold tracking-tight">Settings</h1>
      <p className="mt-1 text-muted">Signed in as {user.email}</p>
      {n ? (
        <div className="mt-6">
          <Alert tone={n.tone}>{n.text}</Alert>
        </div>
      ) : null}

      <div className="mt-8">
        <Section title="Profile" description="The name collaborators will see.">
          <ProfileForm displayName={profile?.display_name ?? ""} />
        </Section>

        <Section title="Password" description="Changing it signs out your other devices.">
          <ChangePasswordForm />
        </Section>

        <Section title="2-step sign-in" description="Ask for a code from your phone as well as your password.">
          {totp ? (
            <div className="space-y-4">
              <Alert tone="success">On since {when.format(new Date(totp.created_at))}.</Alert>
              <form action={removeTotp}>
                <input type="hidden" name="factorId" value={totp.id} />
                <SubmitButton variant="danger" pendingText="Turning off…">
                  Turn off 2-step sign-in
                </SubmitButton>
              </form>
            </div>
          ) : (
            <TwoStepSetup />
          )}
        </Section>

        <Section title="Devices" description="Lost a laptop or used a shared computer?">
          <form action={signOutOtherDevices}>
            <SubmitButton variant="ghost" pendingText="Signing out…">
              Sign out all other devices
            </SubmitButton>
          </form>
        </Section>

        <Section title="Dictionary" description="Words the spell checker accepts for you, in every project.">
          <DictionaryList initial={(words ?? []).map((w) => w.word as string)} />
        </Section>

        <Section title="Git access tokens" description="Tokens you added for pushing and pulling. They're stored encrypted and never shown again.">
          <GitTokenList initial={(tokens ?? []) as { host: string; hint: string; created_at: string }[]} />
        </Section>

        <Section title="Your data" description="A copy of everything LATO stores about you, as a JSON file.">
          <a href="/settings/export" download className={buttonStyles.ghost}>
            Download my data
          </a>
        </Section>

        <Section title="Recent activity" description="Sign-ins and changes on your account. Times in UTC.">
          {activity && activity.length > 0 ? (
            <ul className="glass divide-y divide-line rounded-2xl border border-white/60 ring-1 ring-line/60">
              {activity.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium">{ACTIVITY_LABELS[a.action] ?? a.action}</p>
                    {a.ip ? <p className="truncate text-xs text-muted">IP {a.ip}</p> : null}
                  </div>
                  <time className="shrink-0 text-xs text-muted" dateTime={a.created_at}>
                    {when.format(new Date(a.created_at))}
                  </time>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">No activity yet.</p>
          )}
        </Section>
      </div>
    </div>
  );
}
