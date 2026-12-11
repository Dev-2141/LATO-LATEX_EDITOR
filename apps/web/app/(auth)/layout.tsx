import { ClearLocalCopies } from "@/components/clear-local-copies";
import { Logo } from "@/components/logo";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      <ClearLocalCopies />
      <aside className="relative hidden overflow-hidden panel-dark text-paper lg:flex lg:flex-col lg:justify-between lg:p-12">
        <Logo onDark />
        <div className="max-w-md space-y-6">
          <p className="font-display text-4xl leading-tight">
            Write it once.
            <br />
            <em className="text-accent-wash">Typeset it beautifully.</em>
          </p>
          <p className="text-paper/70">
            LATO is your own LaTeX studio: write, build and keep every version of your papers on a server you
            control.
          </p>
        </div>
        <pre
          aria-hidden="true"
          className="pointer-events-none select-none font-mono text-[13px] leading-6 text-paper/35"
        >
{String.raw`\documentclass{article}
\begin{document}
\section{Introduction}
Every idea starts on a blank page.
\end{document}`}
        </pre>
      </aside>
      <main className="flex items-center justify-center px-5 py-12 sm:px-8">
        <div className="w-full max-w-md">
          <div className="mb-8 lg:hidden">
            <Logo />
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
