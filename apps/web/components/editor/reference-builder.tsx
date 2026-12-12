"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  KEY_PATTERN,
  KIND_FIELDS,
  KIND_NAMES,
  MONTHS,
  REF_KINDS,
  ieeePreview,
  makeKey,
  missingFields,
  monthLabel,
  toBibtex,
  type RefField,
  type RefInput,
  type RefKind,
} from "@/lib/tex/ieee-ref";
import { readLibrary, type LibraryResult } from "@/lib/bridges/refs-import";
import { buttonStyles, cx } from "../ui";

const inputClass = "w-full rounded-lg border border-line-strong bg-surface/80 px-2.5 py-1.5 text-sm text-ink placeholder:text-muted/70 focus:border-ink-soft focus:outline-none";

/**
 * Reference builder: fill in a form, see the reference as IEEE prints it,
 * and add it to a .bib file (optionally citing it at the cursor).
 */
export function ReferenceBuilder({
  bibFiles,
  takenKeys,
  canCite,
  onAdd,
  onImport,
  onClose,
}: {
  bibFiles: string[];
  takenKeys: string[];
  /** A .tex file is open and editable, so \cite can go at the cursor. */
  canCite: boolean;
  onAdd(args: { entry: string; key: string; path: string; cite: boolean }): Promise<string | null>;
  onImport(args: { entries: string; path: string; count: number }): Promise<string | null>;
  onClose(): void;
}) {
  const [mode, setMode] = useState<"form" | "library">("form");
  const [kind, setKind] = useState<RefKind>("article");
  const [values, setValues] = useState<Partial<Record<RefField, string>>>({});
  const [keyEdit, setKeyEdit] = useState<string | null>(null);
  const [path, setPath] = useState(bibFiles[0] ?? "references.bib");
  const [cite, setCite] = useState(canCite);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, busy]);
  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>("[data-first]")?.focus();
  }, []);

  const ref: RefInput = useMemo(() => ({ kind, ...values }), [kind, values]);
  const autoKey = useMemo(() => makeKey(ref, takenKeys), [ref, takenKeys]);
  const key = keyEdit ?? autoKey;
  const keyProblem = !KEY_PATTERN.test(key)
    ? "Use letters, digits and : . _ - only."
    : takenKeys.includes(key)
      ? "That key is already used in this project."
      : null;
  const missing = missingFields(ref);
  const preview = ieeePreview(ref);
  const bibtex = toBibtex(ref, key);
  const set = (f: RefField, v: string) => setValues((x) => ({ ...x, [f]: v }));

  const submit = async () => {
    setTried(true);
    if (missing.length || keyProblem) return;
    setBusy(true);
    setError(null);
    const err = await onAdd({ entry: bibtex, key, path, cite: cite && canCite });
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-ink/30 p-4 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="rb-heading"
        className="glass my-6 w-full max-w-4xl rounded-3xl border border-white/60 bg-paper/95 p-6 shadow-2xl shadow-ink/20 ring-1 ring-line/60"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="rb-heading" className="font-display text-2xl font-semibold">
              Add a reference
            </h2>
            <p className="mt-1 text-sm text-muted">
              Fill in what you have. The preview shows how the IEEE style prints it; the entry is saved as BibTeX for{" "}
              <code className="font-mono text-xs">\bibliographystyle{"{IEEEtran}"}</code>.
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-muted hover:bg-line/50" aria-label="Close">
            <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M5 5l10 10M15 5 5 15" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div role="tablist" aria-label="How to add" className="mt-5 inline-flex rounded-xl border border-line-strong bg-surface/70 p-0.5 text-sm">
          {(["form", "library"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => setMode(m)}
              className={cx("rounded-lg px-3 py-1", mode === m ? "bg-ink-soft text-paper" : "text-ink hover:bg-surface")}
            >
              {m === "form" ? "Fill in a form" : "Import a library"}
            </button>
          ))}
        </div>

        {mode === "library" ? (
          <LibraryImport bibFiles={bibFiles} takenKeys={takenKeys} onImport={onImport} onClose={onClose} />
        ) : (
        <>
        <div role="radiogroup" aria-label="Kind of reference" className="mt-4 flex flex-wrap gap-1.5">
          {REF_KINDS.map((k, i) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              data-first={i === 0 ? "" : undefined}
              onClick={() => setKind(k)}
              className={cx(
                "rounded-full border px-3 py-1 text-xs font-medium",
                kind === k ? "border-ink-soft bg-ink-soft text-paper" : "border-line-strong bg-surface/70 text-ink hover:bg-surface",
              )}
            >
              {KIND_NAMES[k]}
            </button>
          ))}
        </div>

        <div className="mt-5 grid gap-6 md:grid-cols-[1fr_1fr]">
          <form
            className="grid grid-cols-2 gap-x-3 gap-y-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            {KIND_FIELDS[kind].map((spec) => {
              const id = `rb-${spec.field}`;
              const v = values[spec.field] ?? "";
              const bad = tried && spec.required && !v.trim();
              const wide = spec.multiline || ["title", "journal", "booktitle", "school", "url", "site", "organization"].includes(spec.field);
              return (
                <label key={spec.field} htmlFor={id} className={cx("block text-xs", wide && "col-span-2")}>
                  <span className={cx("mb-1 block font-medium", bad ? "text-accent" : "text-ink/80")}>
                    {spec.label}
                    {spec.required ? <span className="text-accent"> *</span> : null}
                  </span>
                  {spec.field === "month" ? (
                    <select id={id} value={v} onChange={(e) => set("month", e.target.value)} className={inputClass}>
                      <option value="">None</option>
                      {MONTHS.map((m) => (
                        <option key={m} value={m}>
                          {monthLabel(m)}
                        </option>
                      ))}
                    </select>
                  ) : spec.field === "degree" ? (
                    <select id={id} value={v || "phd"} onChange={(e) => set("degree", e.target.value)} className={inputClass}>
                      <option value="phd">Ph.D. dissertation</option>
                      <option value="masters">Master&apos;s thesis</option>
                    </select>
                  ) : spec.field === "accessed" ? (
                    <input id={id} type="date" value={v} onChange={(e) => set("accessed", e.target.value)} className={inputClass} />
                  ) : spec.multiline ? (
                    <textarea id={id} rows={3} value={v} placeholder={spec.hint} onChange={(e) => set(spec.field, e.target.value)} className={cx(inputClass, "resize-y")} />
                  ) : (
                    <input id={id} value={v} placeholder={spec.hint} maxLength={1000} onChange={(e) => set(spec.field, e.target.value)} className={inputClass} />
                  )}
                </label>
              );
            })}
            <button type="submit" className="hidden" tabIndex={-1} aria-hidden="true" />
          </form>

          <div className="flex min-w-0 flex-col gap-4">
            <section aria-label="IEEE preview" className="rounded-2xl border border-line/70 bg-surface/70 p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">How IEEE prints it</h3>
              <p className="mt-2 font-serif text-[15px] leading-relaxed text-ink" data-testid="rb-preview">
                <span className="text-muted">[1]&nbsp;</span>
                {preview.map((s, i) => (s.italic ? <i key={i}>{s.text}</i> : <span key={i}>{s.text}</span>))}
              </p>
            </section>
            <section aria-label="BibTeX" className="min-w-0">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">BibTeX entry</h3>
              <pre className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap break-all rounded-xl border border-line/70 bg-ink/[0.04] p-3 font-mono text-xs leading-relaxed text-ink" data-testid="rb-bibtex">
                {bibtex}
              </pre>
            </section>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="block">
                <span className="mb-1 block font-medium text-ink/80">Citation key</span>
                <input value={key} onChange={(e) => setKeyEdit(e.target.value.trim())} className={cx(inputClass, "font-mono")} aria-invalid={Boolean(keyProblem)} />
              </label>
              <label className="block">
                <span className="mb-1 block font-medium text-ink/80">Save in</span>
                {bibFiles.length ? (
                  <select value={path} onChange={(e) => setPath(e.target.value)} className={cx(inputClass, "font-mono")}>
                    {bibFiles.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className={cx(inputClass, "block font-mono text-muted")}>references.bib (new)</span>
                )}
              </label>
            </div>
            {keyProblem ? <p className="text-xs text-accent">{keyProblem}</p> : null}
            <label className={cx("flex items-center gap-2 text-sm", !canCite && "opacity-50")}>
              <input type="checkbox" checked={cite && canCite} disabled={!canCite} onChange={(e) => setCite(e.target.checked)} className="h-4 w-4 accent-ink-soft" />
              <span>
                Also insert <code className="font-mono text-xs">\cite{`{${key}}`}</code> at the cursor
              </span>
            </label>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-end gap-3 border-t border-line/60 pt-4">
          {tried && missing.length ? <p className="mr-auto text-sm text-accent">Still needed: {missing.join(", ")}.</p> : null}
          {error ? <p className="mr-auto text-sm text-accent" role="alert">{error}</p> : null}
          <button type="button" onClick={onClose} className={buttonStyles.ghost} disabled={busy}>
            Cancel
          </button>
          <button type="button" onClick={() => void submit()} className={buttonStyles.primary} disabled={busy}>
            {busy ? "Adding…" : "Add reference"}
          </button>
        </div>
        </>
        )}
      </div>
    </div>
  );
}

/** Brings in a whole library exported from Zotero, Mendeley, EndNote, JabRef… */
function LibraryImport({
  bibFiles,
  takenKeys,
  onImport,
  onClose,
}: {
  bibFiles: string[];
  takenKeys: string[];
  onImport(args: { entries: string; path: string; count: number }): Promise<string | null>;
  onClose(): void;
}) {
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [path, setPath] = useState(bibFiles[0] ?? "references.bib");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const parsed = useMemo((): LibraryResult | { problem: string } | null => {
    if (!text.trim()) return null;
    try {
      return readLibrary(text, takenKeys);
    } catch (e) {
      return { problem: e instanceof Error ? e.message : "That file couldn't be read." };
    }
  }, [text, takenKeys]);
  const refs = parsed && "refs" in parsed ? parsed.refs : [];
  const entries = refs.map((r) => r.bibtex).join("\n");
  const tooBig = new TextEncoder().encode(entries).length > 1_900_000;

  const pick = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) {
      setError("That file is over 2 MB. Export a smaller collection.");
      return;
    }
    setError(null);
    setFileName(f.name);
    setText(await f.text());
  };

  const submit = async () => {
    if (!refs.length || tooBig) return;
    setBusy(true);
    setError(null);
    const err = await onImport({ entries, path, count: refs.length });
    setBusy(false);
    if (err) setError(err);
  };

  const FORMAT = { bibtex: "BibTeX", ris: "RIS", "csl-json": "CSL-JSON" } as const;
  return (
    <>
      <div className="mt-4 grid gap-5 md:grid-cols-[1fr_1fr]">
        <div className="flex min-w-0 flex-col gap-3">
          <p className="text-sm text-muted">
            In Zotero, Mendeley, EndNote or JabRef, export your collection as <b>BibTeX</b>, <b>RIS</b> or <b>CSL-JSON</b>, then choose the file or paste it here.
          </p>
          <label className={cx(buttonStyles.ghost, "cursor-pointer self-start")}>
            <input type="file" accept=".bib,.ris,.json,.txt,.nbib" className="sr-only" aria-label="Choose a library file" onChange={(e) => void pick(e.target.files?.[0])} />
            {fileName ? `Chosen: ${fileName}` : "Choose a file"}
          </label>
          <textarea
            aria-label="Or paste the library"
            value={text}
            onChange={(e) => {
              setFileName(null);
              setText(e.target.value.slice(0, 2_000_000));
            }}
            placeholder={"…or paste it here, e.g.\nTY  - JOUR\nTI  - A mathematical theory of communication\nAU  - Shannon, C. E.\n…\nER  - "}
            className={cx(inputClass, "h-56 resize-y font-mono text-xs")}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          {parsed && "problem" in parsed ? <p className="text-sm text-accent">{parsed.problem}</p> : null}
          {parsed && "refs" in parsed ? (
            <>
              <p className="text-sm" data-testid="lib-summary">
                <b>{refs.length}</b> reference{refs.length === 1 ? "" : "s"} found in {FORMAT[parsed.format]}
                {parsed.duplicates.length ? `; ${parsed.duplicates.length} already in the project (left out: ${parsed.duplicates.slice(0, 5).join(", ")}${parsed.duplicates.length > 5 ? "…" : ""})` : ""}
                {parsed.unreadable ? `; ${parsed.unreadable} without a title (left out)` : ""}.
              </p>
              <ol className="max-h-64 overflow-y-auto rounded-xl border border-line/70 bg-surface/60 text-xs">
                {refs.slice(0, 200).map((r) => (
                  <li key={r.key} className="border-b border-line/50 px-3 py-1.5 last:border-0">
                    <span className="font-mono text-muted">{r.key}</span> <span className="text-muted">· {r.kind}</span>
                    <div className="font-serif text-[13px] text-ink">{r.preview}</div>
                  </li>
                ))}
              </ol>
              {refs.length > 200 ? <p className="text-xs text-muted">Showing the first 200.</p> : null}
            </>
          ) : null}
          <label className="block text-xs">
            <span className="mb-1 block font-medium text-ink/80">Save in</span>
            {bibFiles.length ? (
              <select value={path} onChange={(e) => setPath(e.target.value)} className={cx(inputClass, "font-mono")}>
                {bibFiles.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            ) : (
              <span className={cx(inputClass, "block font-mono text-muted")}>references.bib (new)</span>
            )}
          </label>
        </div>
      </div>
      <div className="mt-6 flex flex-wrap items-center justify-end gap-3 border-t border-line/60 pt-4">
        {tooBig ? <p className="mr-auto text-sm text-accent">That&apos;s more than one .bib file can hold (2 MB). Import it in parts.</p> : null}
        {error ? <p className="mr-auto text-sm text-accent" role="alert">{error}</p> : null}
        <button type="button" onClick={onClose} className={buttonStyles.ghost} disabled={busy}>
          Cancel
        </button>
        <button type="button" onClick={() => void submit()} className={buttonStyles.primary} disabled={busy || !refs.length || tooBig}>
          {busy ? "Importing…" : refs.length ? `Import ${refs.length} reference${refs.length === 1 ? "" : "s"}` : "Import"}
        </button>
      </div>
    </>
  );
}
