import type { Metadata } from "next";
import Link from "next/link";
import { Alert, buttonStyles } from "@/components/ui";
import { ACTIVITY_LABELS } from "@/lib/activity";
import { requireUser } from "@/lib/auth";
import type { AuditRow } from "@/lib/control";
import { uuidSchema } from "@/lib/validation";

export const metadata: Metadata = { title: "Audit log · Control room" };

const PAGE = 100;
const when = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "UTC", timeZoneName: "short",
});

function describe(detail: Record<string, unknown>, targetEmail: string | null) {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(detail ?? {})) {
    if (v === null || v === undefined || v === "") continue;
    if (k === "target") {
      parts.push(`person: ${targetEmail ?? String(v)}`);
      continue;
    }
    parts.push(`${k.replace(/_/g, " ")}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
  }
  return parts.join(" · ").slice(0, 300);
}

export default async function Audit({ searchParams }: PageProps<"/control/audit">) {
  const sp = await searchParams;
  const userParam = typeof sp.user === "string" ? uuidSchema.safeParse(sp.user) : null;
  const who = userParam?.success ? userParam.data : null;
  const action = typeof sp.action === "string" && /^[a-z_]{2,40}$/.test(sp.action) ? sp.action : "";
  const before = typeof sp.before === "string" && /^\d{1,18}$/.test(sp.before) ? Number(sp.before) : null;

  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("admin_audit", { p_user: who, p_action: action || null, p_before: before, p_limit: PAGE });
  if (error) return <Alert tone="error">Couldn&apos;t load the audit log.</Alert>;
  const rows = (data ?? []) as AuditRow[];
  const next = rows.length === PAGE ? rows[rows.length - 1].id : null;
  const qs = (extra: Record<string, string>) =>
    `/control/audit?${new URLSearchParams({ ...(who ? { user: who } : {}), ...(action ? { action } : {}), ...extra })}`;

  return (
    <div className="space-y-4">
      <form className="flex flex-wrap items-end gap-2">
        {who ? <input type="hidden" name="user" value={who} /> : null}
        <label className="text-sm text-muted">
          Show
          <select name="action" defaultValue={action} className="ml-2 rounded-lg border border-line-strong bg-surface px-2.5 py-1.5 text-sm text-ink">
            <option value="">Everything</option>
            {Object.entries(ACTIVITY_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </label>
        <button className={buttonStyles.ghost}>Filter</button>
        {who || action ? <Link className="text-sm text-accent hover:underline" href="/control/audit">Clear</Link> : null}
      </form>
      {who ? <p className="text-sm text-muted">Only activity by or about one person.</p> : null}

      {rows.length === 0 ? (
        <p className="text-sm text-muted">Nothing here.</p>
      ) : (
        <ol className="divide-y divide-line rounded-2xl border border-line bg-surface/70" data-testid="audit">
          {rows.map((r) => (
            <li key={r.id} className="grid gap-1 px-4 py-2.5 text-sm md:grid-cols-[13rem_15rem_1fr]">
              <span className="tabular-nums text-muted">{when.format(new Date(r.created_at))}</span>
              <Link href={`/control/audit?user=${r.user_id}`} className="truncate hover:underline">{r.email ?? "deleted account"}</Link>
              <span>
                <span className="font-medium">{ACTIVITY_LABELS[r.action] ?? r.action}</span>
                {describe(r.detail, r.target_email) ? <span className="ml-2 text-muted">{describe(r.detail, r.target_email)}</span> : null}
                {r.ip ? <span className="ml-2 text-xs text-muted">from {r.ip}</span> : null}
              </span>
            </li>
          ))}
        </ol>
      )}
      {next ? <Link className={buttonStyles.ghost} href={qs({ before: String(next) })}>Older</Link> : null}
    </div>
  );
}
