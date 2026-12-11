"use client";

import { useEffect, useRef } from "react";
import type { OutlineEntry, WordCount } from "@/lib/tex/project-index";
import { cx } from "../ui";

const INDENT = ["pl-2", "pl-2", "pl-4", "pl-7", "pl-10", "pl-12", "pl-14"];

/** The document's headings, in reading order across all its files. */
export function OutlinePanel({
  entries,
  current,
  open,
  onToggle,
  onJump,
  onWordCount,
}: {
  entries: OutlineEntry[];
  /** Index of the heading the cursor is in, or -1. */
  current: number;
  open: boolean;
  onToggle(): void;
  onJump(entry: OutlineEntry): void;
  onWordCount(): void;
}) {
  const top = entries.length ? Math.min(...entries.map((e) => e.level)) : 0;
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [current]);

  return (
    <section aria-label="Outline" className={cx("flex min-h-0 flex-col border-t border-line/70", open ? "max-h-[45%]" : "")}>
      <div className="flex items-center gap-1 px-3 py-2">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex flex-1 items-center gap-1.5 text-left text-xs font-semibold uppercase tracking-wider text-muted hover:text-ink"
        >
          <span aria-hidden="true">{open ? "▾" : "▸"}</span> Outline
          <span className="font-normal normal-case tracking-normal">({entries.length})</span>
        </button>
        <button type="button" onClick={onWordCount} className="rounded-md px-1.5 py-0.5 text-xs text-muted hover:bg-line/50 hover:text-ink" title="Word count">
          Word count
        </button>
      </div>
      {open ? (
        entries.length === 0 ? (
          <p className="px-4 pb-3 text-xs text-muted">Headings such as \section&#123;…&#125; show up here.</p>
        ) : (
          <ol ref={list} className="min-h-0 flex-1 overflow-y-auto pb-2 text-sm">
            {entries.map((e, i) => (
              <li key={`${e.file}:${e.line}:${i}`}>
                <button
                  type="button"
                  onClick={() => onJump(e)}
                  aria-current={i === current ? "true" : undefined}
                  title={`${e.file}, line ${e.line}`}
                  className={cx(
                    "block w-full truncate rounded-md py-1 pr-2 text-left hover:bg-line/40",
                    INDENT[Math.min(6, Math.max(0, e.level - top + 1))],
                    e.level - top === 0 ? "font-semibold text-ink" : "text-ink/85",
                    i === current ? "bg-ink-soft/10 text-ink" : "",
                  )}
                >
                  {e.title}
                  {e.starred ? <span className="ml-1 text-xs text-muted">*</span> : null}
                </button>
              </li>
            ))}
          </ol>
        )
      ) : null}
    </section>
  );
}

export function WordCountDialog({ count, onClose, onJump }: { count: WordCount; onClose(): void; onJump(file: string, line: number): void }) {
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    dialog.current?.querySelector<HTMLElement>("button")?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const total = count.words + count.headings + count.captions + count.footnotes;
  const rows: Array<[string, number]> = [
    ["Running text", count.words],
    ["Headings", count.headings],
    ["Captions", count.captions],
    ["Footnotes", count.footnotes],
  ];
  const fmt = (n: number) => n.toLocaleString();
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-ink/30 p-4 backdrop-blur-sm sm:items-center" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="wc-title"
        className="glass w-full max-w-lg rounded-3xl border border-white/60 bg-paper/95 p-6 shadow-2xl shadow-ink/20 ring-1 ring-line/60"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="wc-title" className="font-display text-2xl font-semibold">
              Word count
            </h2>
            <p className="mt-1 text-sm text-muted">
              From the source of {count.files} {count.files === 1 ? "file" : "files"}, following \input and \include. Commands, maths, code and
              references aren&apos;t words.
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-muted hover:bg-line/50" aria-label="Close">
            <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M5 5l10 10M15 5 5 15" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <p className="mt-5 font-display text-4xl font-semibold tabular-nums" data-testid="wc-total">
          {fmt(total)} <span className="text-base font-normal text-muted">words</span>
        </p>
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between border-b border-line/60 py-1">
              <dt className="text-muted">{k}</dt>
              <dd className="tabular-nums">{fmt(v)}</dd>
            </div>
          ))}
          <div className="flex justify-between border-b border-line/60 py-1">
            <dt className="text-muted">Inline maths</dt>
            <dd className="tabular-nums">{fmt(count.inlineMath)}</dd>
          </div>
          <div className="flex justify-between border-b border-line/60 py-1">
            <dt className="text-muted">Displayed maths</dt>
            <dd className="tabular-nums">{fmt(count.displayMath)}</dd>
          </div>
        </dl>

        {count.bySection.length > 0 ? (
          <>
            <h3 className="mt-6 text-xs font-semibold uppercase tracking-wider text-muted">Running text by section</h3>
            <ol className="mt-2 max-h-64 overflow-y-auto rounded-xl border border-line/70 bg-surface/60 text-sm">
              {count.bySection.map((s, i) => (
                <li key={`${s.file}:${s.line}:${i}`} className="flex items-center justify-between gap-3 border-b border-line/50 px-3 py-1.5 last:border-0">
                  <button type="button" onClick={() => onJump(s.file, s.line)} className="truncate text-left hover:underline">
                    {s.title}
                  </button>
                  <span className="shrink-0 tabular-nums text-muted">{fmt(s.words)}</span>
                </li>
              ))}
            </ol>
          </>
        ) : null}
      </div>
    </div>
  );
}
