import type { Metadata } from "next";
import Link from "next/link";
import { SubmitButton } from "@/components/submit-button";
import { Alert, buttonStyles } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { bytes, type Person } from "@/lib/control";
import { liftSuspension, setLimits, suspendPerson } from "../actions";

export const metadata: Metadata = { title: "People · Control room" };

const PAGE = 50;
const NOTICES: Record<string, { tone: "success" | "error"; text: string }> = {
  "limits-saved": { tone: "success", text: "Limits saved." },
  "limits-invalid": { tone: "error", text: "Projects must be 0 to 10,000 and builds 0 to 3,600 an hour." },
  suspended: { tone: "success", text: "Suspended. They're signed out everywhere and can't sign back in until it ends." },
  lifted: { tone: "success", text: "Suspension lifted. They can sign in again." },
  "admin-protected": { tone: "error", text: "Admins can't be suspended from here." },
  "not-yourself": { tone: "error", text: "You can't suspend yourself." },
  "slow-down": { tone: "error", text: "Too many changes at once. Wait a few minutes." },
  failed: { tone: "error", text: "That didn't work. Try again." },
};
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const dateTime = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" });
const inputCls = "w-full rounded-lg border border-line-strong bg-surface px-2.5 py-1.5 text-sm";

export default async function People({ searchParams }: PageProps<"/control/people">) {
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 100) : "";
  const page = Math.max(0, Number(typeof sp.page === "string" ? sp.page : 0) || 0);
  const notice = typeof sp.notice === "string" ? NOTICES[sp.notice] : undefined;
  const { supabase, user } = await requireUser();
  const { data, error } = await supabase.rpc("admin_people", { p_search: q, p_limit: PAGE, p_offset: page * PAGE });
  if (error) return <Alert tone="error">Couldn&apos;t load people.</Alert>;
  const people = (data ?? []) as Person[];
  const total = people[0]?.total ?? 0;

  return (
    <div className="space-y-5">
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      <form className="flex max-w-xl gap-2" role="search">
        <label htmlFor="q" className="sr-only">Search people</label>
        <input id="q" name="q" defaultValue={q} placeholder="Search by email or name" className={`${inputCls} py-2.5`} />
        <button className={buttonStyles.ghost}>Search</button>
      </form>
      <p className="text-sm text-muted">{total} {total === 1 ? "person" : "people"}{q ? ` matching “${q}”` : ""}</p>

      <ul className="space-y-3">
        {people.map((p) => (
          <li key={p.id} className="rounded-2xl border border-line bg-surface/70 p-4" data-testid="person">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-medium">
                  {p.display_name || p.email}
                  {p.is_admin ? <span className="ml-2 rounded-full bg-ink-soft px-2 py-0.5 text-xs text-paper">Admin</span> : null}
                  {p.suspended_until ? (
                    <span className="ml-2 rounded-full bg-accent px-2 py-0.5 text-xs text-paper">Suspended until {date.format(new Date(p.suspended_until))}</span>
                  ) : null}
                </p>
                <p className="truncate text-sm text-muted">{p.email}</p>
                <p className="mt-1 text-xs text-muted">
                  Joined {date.format(new Date(p.created_at))} · last sign-in {p.last_sign_in_at ? dateTime.format(new Date(p.last_sign_in_at)) : "never"} ·{" "}
                  {p.has_2fa ? "2-step on" : "no 2-step"}
                </p>
              </div>
              <dl className="grid grid-cols-3 gap-4 text-right text-sm">
                <div><dt className="text-xs text-muted">Projects</dt><dd className="tabular-nums">{p.projects} / {p.max_projects}</dd></div>
                <div><dt className="text-xs text-muted">Storage</dt><dd className="tabular-nums">{bytes(p.storage_bytes)}</dd></div>
                <div><dt className="text-xs text-muted">Builds 24 h</dt><dd className="tabular-nums">{p.builds_24h} <span className="text-muted">({p.builds_per_hour}/h max)</span></dd></div>
              </dl>
            </div>

            <details className="mt-3 group">
              <summary className="cursor-pointer text-sm font-semibold text-accent">Manage</summary>
              <div className="mt-3 grid gap-4 md:grid-cols-2">
                <form action={setLimits} className="space-y-2 rounded-xl border border-line p-3">
                  <p className="text-sm font-medium">Quotas</p>
                  <input type="hidden" name="id" value={p.id} />
                  <input type="hidden" name="q" value={q} />
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-xs text-muted">Projects
                      <input name="max_projects" type="number" min={0} max={10000} defaultValue={p.max_projects} className={inputCls} />
                    </label>
                    <label className="text-xs text-muted">Builds per hour
                      <input name="builds_per_hour" type="number" min={0} max={3600} defaultValue={p.builds_per_hour} className={inputCls} />
                    </label>
                  </div>
                  <label className="block text-xs text-muted">Note (only admins see it)
                    <input name="note" maxLength={200} defaultValue={p.note} className={inputCls} />
                  </label>
                  <SubmitButton variant="ghost" pendingText="Saving…">Save quotas</SubmitButton>
                </form>

                {p.is_admin || p.id === user.id ? (
                  <p className="rounded-xl border border-line p-3 text-sm text-muted">Admins can&apos;t be suspended here.</p>
                ) : p.suspended_until ? (
                  <form action={liftSuspension} className="space-y-2 rounded-xl border border-line p-3">
                    <p className="text-sm font-medium">Suspended</p>
                    <input type="hidden" name="id" value={p.id} />
                    <input type="hidden" name="q" value={q} />
                    <SubmitButton variant="ghost" pendingText="Lifting…">Lift suspension</SubmitButton>
                  </form>
                ) : (
                  <form action={suspendPerson} className="space-y-2 rounded-xl border border-line p-3">
                    <p className="text-sm font-medium">Suspend</p>
                    <p className="text-xs text-muted">Signs them out everywhere and blocks sign-in. Their projects stay safe.</p>
                    <input type="hidden" name="id" value={p.id} />
                    <input type="hidden" name="q" value={q} />
                    <div className="grid grid-cols-2 gap-2">
                      <label className="text-xs text-muted">For
                        <select name="days" defaultValue="7" className={inputCls}>
                          <option value="1">1 day</option>
                          <option value="7">7 days</option>
                          <option value="30">30 days</option>
                          <option value="3650">Until lifted</option>
                        </select>
                      </label>
                      <label className="text-xs text-muted">Reason
                        <input name="reason" maxLength={200} className={inputCls} />
                      </label>
                    </div>
                    <SubmitButton variant="danger" pendingText="Suspending…">Suspend</SubmitButton>
                  </form>
                )}
              </div>
              <Link href={`/control/audit?user=${p.id}`} className="mt-3 inline-block text-sm text-accent hover:underline">
                Their activity
              </Link>
            </details>
          </li>
        ))}
      </ul>

      <div className="flex gap-2">
        {page > 0 ? <Link className={buttonStyles.ghost} href={`/control/people?${new URLSearchParams({ q, page: String(page - 1) })}`}>Previous</Link> : null}
        {(page + 1) * PAGE < total ? <Link className={buttonStyles.ghost} href={`/control/people?${new URLSearchParams({ q, page: String(page + 1) })}`}>Next</Link> : null}
      </div>
    </div>
  );
}
