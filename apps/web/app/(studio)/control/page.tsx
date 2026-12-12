import type { Metadata } from "next";
import Link from "next/link";
import { Alert } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { bytes, forgeHealth, type Overview } from "@/lib/control";

export const metadata: Metadata = { title: "Control room" };

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-2xl border border-line bg-surface/70 p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-1 font-display text-3xl font-semibold tabular-nums">{value}</p>
      {note ? <p className="mt-0.5 text-xs text-muted">{note}</p> : null}
    </div>
  );
}

const hourFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", timeZone: "UTC" });

/** Builds per hour for the last 24 hours; failed builds stacked in crimson. */
function BuildChart({ rows }: { rows: Overview["builds_by_hour"] }) {
  const now = new Date();
  now.setUTCMinutes(0, 0, 0);
  const slots = Array.from({ length: 24 }, (_, i) => {
    const h = new Date(now.getTime() - (23 - i) * 3600_000);
    const row = rows.find((r) => new Date(r.hour).getTime() === h.getTime());
    return { h, builds: row?.builds ?? 0, failed: row?.failed ?? 0 };
  });
  const max = Math.max(4, ...slots.map((s) => s.builds));
  const SLOT = 44;
  const W = 24 * SLOT;
  const H = 140;
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H + 18}`} className="h-auto w-full" role="img" aria-label="Builds per hour, last 24 hours">
        <line x1={0} x2={W} y1={H} y2={H} className="stroke-line-strong" strokeWidth={1} />
        {slots.map((s, i) => {
          const okH = ((s.builds - s.failed) / max) * (H - 6);
          const badH = (s.failed / max) * (H - 6);
          const x = i * SLOT + 6;
          return (
            <g key={i}>
              <title>{`${hourFmt.format(s.h)}:00 UTC: ${s.builds} builds, ${s.failed} failed`}</title>
              {okH > 0 ? <rect x={x} y={H - okH - badH} width={SLOT - 12} height={okH} rx={4} className="fill-ink-soft" /> : null}
              {badH > 0 ? <rect x={x} y={H - badH} width={SLOT - 12} height={badH} rx={4} className="fill-accent" /> : null}
              {i % 4 === 0 ? (
                <text x={x + (SLOT - 12) / 2} y={H + 15} textAnchor="middle" fontSize={11} className="fill-muted">
                  {hourFmt.format(s.h)}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      <figcaption className="mt-2 flex gap-4 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-ink-soft" />Built</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-accent" />Failed, timed out or busy</span>
        <span>Hours in UTC</span>
      </figcaption>
    </figure>
  );
}

export default async function ControlOverview() {
  const { supabase } = await requireUser();
  const [{ data, error }, forge] = await Promise.all([supabase.rpc("admin_overview"), forgeHealth()]);
  if (error || !data) return <Alert tone="error">Couldn&apos;t load the overview.</Alert>;
  const o = data as Overview;
  const failRate = o.builds_24h ? Math.round((o.failed_24h / o.builds_24h) * 100) : 0;

  return (
    <div className="space-y-8">
      <section aria-labelledby="people-h">
        <h2 id="people-h" className="font-display text-xl font-semibold">People and projects</h2>
        <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Tile label="People" value={String(o.people)} note={`${o.new_7d} new this week`} />
          <Tile label="Signed in, 24 h" value={String(o.active_24h)} note={`${o.suspended} suspended`} />
          <Tile label="Projects" value={String(o.projects)} note={`${o.binned} in bins`} />
          <Tile label="Storage" value={bytes(o.text_bytes + o.blob_bytes)} note={`${bytes(o.blob_bytes)} images and files`} />
        </div>
      </section>

      <section aria-labelledby="forge-h">
        <h2 id="forge-h" className="font-display text-xl font-semibold">Build health</h2>
        <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Tile
            label="Forge"
            value={forge.up ? (forge.busy ? "Building" : "Idle") : "Down"}
            note={forge.up ? `${forge.waiting} waiting · answered in ${forge.ms} ms` : "The compile service isn't answering"}
          />
          <Tile label="Builds, 24 h" value={String(o.builds_24h)} note={`${o.failed_24h} failed (${failRate}%) · ${o.busy_24h} refused as busy`} />
          <Tile label="Typical build" value={`${(o.median_ms_24h / 1000).toFixed(1)} s`} note="median, last 24 h" />
          <Tile label="Slow builds" value={`${(o.p95_ms_24h / 1000).toFixed(1)} s`} note="95th percentile" />
        </div>
        {!forge.up ? (
          <div className="mt-3">
            <Alert tone="error">Forge is down: nobody can build PDFs. Run <code>docker compose up -d forge</code> on the server.</Alert>
          </div>
        ) : null}
        <div className="mt-4 rounded-2xl border border-line bg-surface/70 p-4">
          <BuildChart rows={o.builds_by_hour} />
        </div>
      </section>

      <section aria-labelledby="heavy-h">
        <h2 id="heavy-h" className="font-display text-xl font-semibold">Unusual volume</h2>
        {o.heavy_builders.length === 0 ? (
          <p className="mt-2 text-sm text-muted">Nobody has built more than 40 times in the last hour.</p>
        ) : (
          <div className="mt-2 space-y-2" data-testid="heavy-builders">
            <Alert tone="error">These people built more than 40 times in the last hour. Check they&apos;re not abusing Forge.</Alert>
            <ul className="divide-y divide-line rounded-2xl border border-line bg-surface/70">
              {o.heavy_builders.map((h) => (
                <li key={h.user_id} className="flex items-center justify-between px-4 py-2 text-sm">
                  <Link className="font-medium hover:underline" href={`/control/people?q=${encodeURIComponent(h.email)}`}>{h.email}</Link>
                  <span className="tabular-nums text-muted">{h.builds} builds</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
