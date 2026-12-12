"use client";

import { useState } from "react";
import { removeGitToken } from "@/app/(editor)/projects/[id]/git-actions";

/** Hosts you've stored a Git token for, with a way to remove each. */
export function GitTokenList({ initial }: { initial: { host: string; hint: string; created_at: string }[] }) {
  const [tokens, setTokens] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  if (tokens.length === 0) return <p className="text-sm text-muted">None yet. You add one from a project&apos;s Git button.</p>;
  return (
    <div>
      {error ? (
        <p role="alert" className="mb-2 text-sm text-accent">
          {error}
        </p>
      ) : null}
      <ul className="divide-y divide-line/60 rounded-xl border border-line/70 bg-surface/60 text-sm" aria-label="Your Git tokens">
        {tokens.map((t) => (
          <li key={t.host} className="flex items-center justify-between gap-3 px-3 py-2">
            <span>
              <span className="font-medium">{t.host}</span> <span className="font-mono text-xs text-muted">…{t.hint}</span>{" "}
              <span className="text-xs text-muted">added {new Date(t.created_at).toLocaleDateString()}</span>
            </span>
            <button
              type="button"
              className="text-xs text-accent hover:underline"
              onClick={async () => {
                const res = await removeGitToken(t.host);
                if (res.ok) setTokens((xs) => xs.filter((x) => x.host !== t.host));
                else setError(res.error);
              }}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
