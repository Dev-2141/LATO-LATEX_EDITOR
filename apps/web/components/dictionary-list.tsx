"use client";

import { useState } from "react";
import { removeWord } from "@/app/(editor)/projects/[id]/spell-actions";

/** The person's own dictionary, with a way to take words out again. */
export function DictionaryList({ initial }: { initial: string[] }) {
  const [words, setWords] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  if (words.length === 0) {
    return <p className="text-sm text-muted">No words yet. Right-click a word the spell checker underlines and choose “Add to my dictionary”.</p>;
  }
  return (
    <div>
      {error ? (
        <p role="alert" className="mb-2 text-sm text-accent">
          {error}
        </p>
      ) : null}
      <ul className="flex flex-wrap gap-2" aria-label="Words in your dictionary">
        {words.map((w) => (
          <li key={w} className="flex items-center gap-1 rounded-full border border-line-strong bg-surface/70 py-0.5 pl-3 pr-1 text-sm">
            {w}
            <button
              type="button"
              aria-label={`Remove ${w}`}
              className="rounded-full px-1.5 text-muted hover:bg-line/60 hover:text-ink"
              onClick={async () => {
                const res = await removeWord(w);
                if (res.ok) setWords((xs) => xs.filter((x) => x !== w));
                else setError(`Couldn't remove “${w}”.`);
              }}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-muted">{words.length} of 5,000 words.</p>
    </div>
  );
}
