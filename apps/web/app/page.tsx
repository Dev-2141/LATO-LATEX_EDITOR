import Link from "next/link";
import { Logo } from "@/components/logo";
import { buttonStyles } from "@/components/ui";

const PILLARS = [
  { name: "Write", text: "A focused LaTeX editor with your files, folders and templates." },
  { name: "Build", text: "Sandboxed builds that turn your source into a PDF in seconds." },
  { name: "Together", text: "Co-write live, leave margin notes and suggest changes." },
  { name: "Keep", text: "Every version saved and backed up, so nothing is ever lost." },
];

export default function Home() {
  return (
    <div className="flex min-h-screen flex-col">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-5 py-6">
        <Logo />
        <nav className="flex items-center gap-2">
          <Link href="/sign-in" className="rounded-lg px-3 py-2 text-sm font-semibold text-ink hover:bg-line/60">
            Sign in
          </Link>
          <Link href="/sign-up" className={buttonStyles.primary}>
            Get started
          </Link>
        </nav>
      </header>

      <main className="flex-1">
        <section>
          <div className="mx-auto grid max-w-6xl items-center gap-12 px-5 py-20 lg:grid-cols-[1.2fr_1fr] lg:py-28">
            <div>
              <p className="mb-5 inline-flex glass rounded-full border border-white/60 px-3 py-1 ring-1 ring-line/60 text-xs font-semibold uppercase tracking-[0.14em] text-accent">
                Self-hosted LaTeX studio
              </p>
              <h1 className="font-display text-5xl font-semibold leading-[1.05] tracking-tight sm:text-6xl">
                Your papers, typeset
                <br />
                <em className="text-accent">on your own terms.</em>
              </h1>
              <p className="mt-6 max-w-xl text-lg text-muted">
                LATO is a browser-based studio for writing LaTeX: edit, build, preview and keep every version,
                on a server you control.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <Link href="/sign-up" className={`${buttonStyles.accent} px-6 py-3 text-base`}>
                  Create your account
                </Link>
                <Link href="/sign-in" className={`${buttonStyles.ghost} px-6 py-3 text-base`}>
                  Sign in
                </Link>
              </div>
            </div>
            <div className="rounded-3xl p-6 glass border border-white/60 ring-1 ring-line/60 shadow-2xl shadow-ink-soft/[0.06]">
              <div className="mb-4 flex gap-1.5" aria-hidden="true">
                <span className="h-3 w-3 rounded-full bg-line-strong" />
                <span className="h-3 w-3 rounded-full bg-line-strong" />
                <span className="h-3 w-3 rounded-full bg-line-strong" />
              </div>
              <pre className="overflow-x-auto font-mono text-[13px] leading-6 text-ink-soft">
{String.raw`\documentclass{article}
\title{On Quiet Machines}
\begin{document}
\maketitle
\section{Introduction}
Good tools disappear,
leaving only the work.
\end{document}`}
              </pre>
            </div>
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-5 py-16">
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {PILLARS.map((p) => (
              <li key={p.name} className="rounded-3xl p-6 glass border border-white/60 ring-1 ring-line/60 shadow-lg shadow-ink-soft/[0.06]">
                <h2 className="font-display text-2xl font-semibold">{p.name}</h2>
                <p className="mt-2 text-sm text-muted">{p.text}</p>
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="border-t border-line py-6 text-center text-xs text-muted">
        LATO · Phase 0 preview: accounts and projects. The editor arrives in Phase 1.
      </footer>
    </div>
  );
}
