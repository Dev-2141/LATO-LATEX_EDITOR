import type { Metadata } from "next";
import Link from "next/link";
import { CreateProjectForm } from "@/components/create-project-form";
import { ImportZip } from "@/components/import-zip";
import { SubmitButton } from "@/components/submit-button";
import { Alert, buttonStyles, cx } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { TEMPLATES } from "@/lib/templates/catalog.generated";
import { binProject, copyProject, restoreProject, setTemplate } from "./actions";

export const metadata: Metadata = { title: "Projects" };

const BIN_DAYS = 30;
const dateFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

export default async function ProjectsPage({ searchParams }: PageProps<"/projects">) {
  const params = await searchParams;
  const inBin = params.view === "bin";
  const { supabase, user } = await requireUser();

  const base = supabase.from("projects").select("id, name, owner_id, created_at, updated_at, deleted_at, is_template");
  const listQuery = (inBin ? base.not("deleted_at", "is", null) : base.is("deleted_at", null))
    .order(inBin ? "deleted_at" : "updated_at", { ascending: false })
    .limit(200);

  const [{ data: projects, error }, { count: binCount }, { data: myTemplates }] = await Promise.all([
    listQuery,
    supabase.from("projects").select("id", { count: "exact", head: true }).not("deleted_at", "is", null),
    supabase
      .from("projects")
      .select("id, name")
      .eq("is_template", true)
      .eq("owner_id", user.id)
      .is("deleted_at", null)
      .order("name")
      .limit(50),
  ]);
  const builtins = TEMPLATES.map(({ id, name, description, category }) => ({ id, name, description, category }));

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-4xl font-semibold tracking-tight">Projects</h1>
          <p className="mt-1 text-muted">Each project holds one document: its files, images and bibliography.</p>
        </div>
        <div className="flex glass rounded-xl border border-white/60 p-1 text-sm ring-1 ring-line/60" role="tablist">
          <Link
            href="/projects"
            role="tab"
            aria-selected={!inBin}
            className={cx("rounded-lg px-3 py-1.5 font-medium", !inBin ? "bg-ink-soft text-paper" : "text-muted hover:text-ink")}
          >
            Active
          </Link>
          <Link
            href="/projects?view=bin"
            role="tab"
            aria-selected={inBin}
            className={cx("rounded-lg px-3 py-1.5 font-medium", inBin ? "bg-ink-soft text-paper" : "text-muted hover:text-ink")}
          >
            Bin{binCount ? ` (${binCount})` : ""}
          </Link>
        </div>
      </div>

      {params.notice === "password-reset" ? (
        <Alert tone="success">Your new password is saved and other devices were signed out.</Alert>
      ) : null}

      {!inBin ? (
        <div className="rounded-3xl p-6 glass border border-white/60 ring-1 ring-line/60 shadow-lg shadow-ink-soft/[0.06]">
          <CreateProjectForm builtins={builtins} mine={myTemplates ?? []} />
          <div className="mt-5">
            <ImportZip />
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted">
          Projects stay in the bin for {BIN_DAYS} days, then they&apos;re deleted for good. Restore one to bring it
          back.
        </p>
      )}

      {error ? <Alert tone="error">Couldn&apos;t load your projects. Please refresh the page.</Alert> : null}

      {projects && projects.length === 0 ? (
        <EmptyState inBin={inBin} />
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {projects?.map((p) => {
            const purgeOn = p.deleted_at
              ? new Date(new Date(p.deleted_at).getTime() + BIN_DAYS * 86_400_000)
              : null;
            return (
              <li key={p.id} className="flex flex-col rounded-3xl p-5 glass border border-white/60 ring-1 ring-line/60 shadow-lg shadow-ink-soft/[0.06] transition-transform duration-300 hover:-translate-y-0.5">
                <Link href={inBin ? "/projects?view=bin" : `/projects/${p.id}`} tabIndex={-1} aria-hidden="true" className="mb-4 flex h-24 items-center justify-center rounded-2xl bg-linear-to-br from-accent-wash via-paper to-line/60 font-mono text-xs text-ink-soft/70">
                  \begin{"{document}"}
                </Link>
                <h2 className="flex items-center gap-2 font-display text-xl font-semibold" title={p.name}>
                  <span className="truncate">{p.name}</span>
                  {p.is_template ? (
                    <span className="shrink-0 rounded-full bg-accent-wash px-2 py-0.5 font-sans text-[10px] font-semibold uppercase tracking-wide text-accent">
                      Template
                    </span>
                  ) : null}
                </h2>
                <p className="mt-1 text-xs text-muted">
                  {purgeOn
                    ? `Deleted for good on ${dateFmt.format(purgeOn)}`
                    : `Created ${dateFmt.format(new Date(p.created_at))}`}
                  {p.owner_id === user.id ? " · Owner" : ""}
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
                  {inBin ? (
                    <form action={restoreProject}>
                      <input type="hidden" name="id" value={p.id} />
                      <SubmitButton variant="ghost" pendingText="Restoring…">
                        Restore
                      </SubmitButton>
                    </form>
                  ) : (
                    <>
                      <Link href={`/projects/${p.id}`} className={`${buttonStyles.primary} px-3.5 py-1.5`}>
                        Open
                      </Link>
                      <form action={copyProject} className="mr-auto">
                        <input type="hidden" name="id" value={p.id} />
                        <SubmitButton variant="ghost" pendingText="Copying…" className="px-3 py-1.5">
                          Copy
                        </SubmitButton>
                      </form>
                      {p.owner_id === user.id ? (
                        <form action={setTemplate}>
                          <input type="hidden" name="id" value={p.id} />
                          <input type="hidden" name="on" value={p.is_template ? "false" : "true"} />
                          <SubmitButton variant="ghost" pendingText="Saving…" className="px-3 py-1.5" title={p.is_template ? "Stop offering this project as a template" : "Offer this project as a starting point for new ones"}>
                            {p.is_template ? "Unmark" : "As template"}
                          </SubmitButton>
                        </form>
                      ) : null}
                      {p.owner_id === user.id ? (
                        <form action={binProject}>
                          <input type="hidden" name="id" value={p.id} />
                          <SubmitButton variant="danger" pendingText="Moving…" className="px-3 py-1.5">
                            Move to bin
                          </SubmitButton>
                        </form>
                      ) : null}
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function EmptyState({ inBin }: { inBin: boolean }) {
  return (
    <div className="flex flex-col items-center rounded-3xl border border-dashed border-line-strong glass px-6 py-16 text-center">
      <svg viewBox="0 0 80 80" className="h-20 w-20" aria-hidden="true">
        <rect x="16" y="10" width="48" height="60" rx="6" className="fill-surface stroke-line-strong" strokeWidth="2" />
        <path d="M26 26h28M26 34h28M26 42h18" className="stroke-line-strong" strokeWidth="2" strokeLinecap="round" />
        <circle cx="56" cy="56" r="10" className="fill-accent" />
        <path d="M56 51v10M51 56h10" className="stroke-white" strokeWidth="2.5" strokeLinecap="round" />
      </svg>
      <h2 className="mt-5 font-display text-2xl font-semibold">
        {inBin ? "The bin is empty" : "No projects yet"}
      </h2>
      <p className="mt-2 max-w-sm text-sm text-muted">
        {inBin
          ? "Projects you move to the bin wait here for 30 days."
          : "Create your first project above, then open it to write and build your PDF."}
      </p>
    </div>
  );
}
