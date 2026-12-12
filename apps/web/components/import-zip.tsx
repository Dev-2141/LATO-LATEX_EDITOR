"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { buttonStyles, cx } from "./ui";

type Skipped = { path: string; reason: string };

/** Starts a project from a .zip (one made by LATO or any other LaTeX editor). */
export function ImportZip() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<Skipped[] | null>(null);

  const send = async (file: File) => {
    setBusy(true);
    setError(null);
    setSkipped(null);
    try {
      const form = new FormData();
      form.set("archive", file, file.name);
      const res = await fetch("/api/import", { method: "POST", body: form });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error ?? `Import failed (HTTP ${res.status}).`);
        return;
      }
      if (body.skipped?.length) {
        // Show what was left out before moving on.
        setSkipped(body.skipped);
        setTimeout(() => router.push(`/projects/${body.projectId}`), 2500);
      } else router.push(`/projects/${body.projectId}`);
    } catch {
      setError("Import failed. Check your connection and try again.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <div className="rounded-2xl border border-dashed border-line-strong bg-surface/50 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="mr-auto">
          <p className="text-sm font-medium">Import a .zip</p>
          <p className="text-xs text-muted">From LATO or any other LaTeX editor. The main file and engine are worked out for you. Up to 100 MB.</p>
        </div>
        <input
          ref={input}
          type="file"
          accept=".zip,application/zip"
          aria-label="Choose a .zip to import"
          className="sr-only"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void send(f);
          }}
        />
        <button type="button" className={cx(buttonStyles.ghost)} disabled={busy} onClick={() => input.current?.click()}>
          {busy ? "Importing…" : "Choose .zip"}
        </button>
      </div>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-accent">
          {error}
        </p>
      ) : null}
      {skipped ? (
        <div className="mt-3 text-sm" role="status">
          <p className="font-medium">Imported. Left out {skipped.length}:</p>
          <ul className="mt-1 max-h-32 list-disc overflow-y-auto pl-5 text-xs text-muted">
            {skipped.slice(0, 50).map((s) => (
              <li key={s.path}>
                <span className="font-mono">{s.path}</span>: {s.reason}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
