"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { plainToLatex } from "@/lib/tex/quick-text";
import { buttonStyles, cx } from "../ui";

const EXAMPLE = `# Results
Our method cuts delay by 40% -- see Fig. 2.
It is **faster** and works on *real* data.

- Fewer retransmissions
- Lower energy use`;

/**
 * Quick text: write ordinary text in a separate box, see the LaTeX it becomes,
 * and put it into the document at the cursor.
 */
export function QuickText({
  text,
  onText,
  canInsert,
  needsUrlPackage,
  onInsert,
  onClose,
}: {
  text: string;
  onText(text: string): void;
  canInsert: boolean;
  /** The document uses web addresses but loads neither url nor hyperref. */
  needsUrlPackage: boolean;
  onInsert(latex: string): void;
  onClose(): void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState(false);
  const latex = useMemo(() => plainToLatex(text), [text]);
  const hasUrl = latex.includes("\\url{");

  useEffect(() => {
    box.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const insert = () => latex.trim() && canInsert && onInsert(latex);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(latex);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard refused: nothing to do */
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-ink/30 p-4 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="qt-title"
        className="glass my-6 w-full max-w-5xl rounded-3xl border border-white/60 bg-paper/95 p-6 shadow-2xl shadow-ink/20 ring-1 ring-line/60"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="qt-title" className="font-display text-2xl font-semibold">
              Quick text
            </h2>
            <p className="mt-1 text-sm text-muted">
              Write normally on the left. Symbols like % &amp; $ _ are made safe, and the LaTeX appears on the right, ready to insert where your cursor is.
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-muted hover:bg-line/50" aria-label="Close">
            <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M5 5l10 10M15 5 5 15" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div className="mt-5 grid gap-4 md:grid-cols-2">
          <label className="flex min-w-0 flex-col">
            <span className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-muted">Your text</span>
            <textarea
              ref={box}
              value={text}
              onChange={(e) => onText(e.target.value.slice(0, 200_000))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  insert();
                }
              }}
              placeholder={EXAMPLE}
              spellCheck
              aria-label="Your text"
              className="h-80 resize-y rounded-2xl border border-line-strong bg-surface/80 p-3 font-serif text-[15px] leading-relaxed text-ink placeholder:text-muted/60 focus:border-ink-soft focus:outline-none"
            />
          </label>
          <div className="flex min-w-0 flex-col">
            <span className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-muted">LaTeX</span>
            <pre
              data-testid="qt-latex"
              className="h-80 overflow-auto whitespace-pre-wrap break-words rounded-2xl border border-line/70 bg-ink/[0.04] p-3 font-mono text-xs leading-relaxed text-ink"
            >
              {latex || <span className="text-muted">The LaTeX version shows up here as you type.</span>}
            </pre>
          </div>
        </div>

        <details className="mt-4 text-sm text-muted">
          <summary className="cursor-pointer select-none text-ink/80">What you can type</summary>
          <ul className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">
            <li><code className="font-mono text-xs"># Title</code>, <code className="font-mono text-xs">## Title</code>: section, subsection</li>
            <li><code className="font-mono text-xs">- item</code> or <code className="font-mono text-xs">1. item</code>: bulleted or numbered list</li>
            <li><code className="font-mono text-xs">**bold**</code>, <code className="font-mono text-xs">*italic*</code>, <code className="font-mono text-xs">`code`</code></li>
            <li>Blank line: new paragraph. Web addresses become links.</li>
            <li>&quot;Quotes&quot;, -- dashes and ... are set properly.</li>
            <li>Ctrl+Enter inserts.</li>
          </ul>
        </details>

        {hasUrl && needsUrlPackage ? (
          <p className="mt-3 rounded-xl bg-accent-wash px-3 py-2 text-sm text-accent">
            Your text has a web address. Add <code className="font-mono text-xs">\usepackage{"{url}"}</code> to the preamble so it builds.
          </p>
        ) : null}

        <div className="mt-5 flex flex-wrap items-center justify-end gap-3 border-t border-line/60 pt-4">
          {!canInsert ? <p className="mr-auto text-sm text-muted">Open a .tex file you can edit to insert here. You can still copy the LaTeX.</p> : null}
          <button type="button" onClick={() => onText("")} className={cx(buttonStyles.ghost, canInsert && "mr-auto")} disabled={!text}>
            Clear
          </button>
          <button type="button" onClick={() => void copy()} className={buttonStyles.ghost} disabled={!latex}>
            {copied ? "Copied" : "Copy LaTeX"}
          </button>
          <button type="button" onClick={insert} className={buttonStyles.primary} disabled={!latex.trim() || !canInsert}>
            Insert at cursor
          </button>
        </div>
      </div>
    </div>
  );
}
