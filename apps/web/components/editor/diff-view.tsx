"use client";

import { diffLines } from "diff";
import { useMemo, useState } from "react";
import { cx } from "../ui";

type Row =
  | { type: "add" | "del" | "same"; text: string; oldNo: number | null; newNo: number | null }
  | { type: "fold"; id: number; rows: Row[] };

const CONTEXT = 3;

function splitLines(value: string) {
  const lines = value.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Line-by-line diff rows, with long unchanged stretches folded away. */
export function diffRows(before: string, after: string): { rows: Row[]; added: number; removed: number } {
  const flat: Exclude<Row, { type: "fold" }>[] = [];
  let oldNo = 1;
  let newNo = 1;
  let added = 0;
  let removed = 0;
  for (const part of diffLines(before, after)) {
    for (const text of splitLines(part.value)) {
      if (part.added) {
        flat.push({ type: "add", text, oldNo: null, newNo: newNo++ });
        added++;
      } else if (part.removed) {
        flat.push({ type: "del", text, oldNo: oldNo++, newNo: null });
        removed++;
      } else {
        flat.push({ type: "same", text, oldNo: oldNo++, newNo: newNo++ });
      }
    }
  }
  const rows: Row[] = [];
  let i = 0;
  let foldId = 0;
  while (i < flat.length) {
    if (flat[i].type !== "same") {
      rows.push(flat[i++]);
      continue;
    }
    let j = i;
    while (j < flat.length && flat[j].type === "same") j++;
    const run = flat.slice(i, j);
    const keepHead = i === 0 ? 0 : CONTEXT;
    const keepTail = j === flat.length ? 0 : CONTEXT;
    if (run.length > keepHead + keepTail + 2) {
      rows.push(...run.slice(0, keepHead));
      rows.push({ type: "fold", id: foldId++, rows: run.slice(keepHead, run.length - keepTail) });
      rows.push(...run.slice(run.length - keepTail));
    } else {
      rows.push(...run);
    }
    i = j;
  }
  return { rows, added, removed };
}

export function DiffView({ before, after, emptyNote }: { before: string; after: string; emptyNote?: string }) {
  const { rows, added, removed } = useMemo(() => diffRows(before, after), [before, after]);
  const [open, setOpen] = useState<Set<number>>(new Set());

  if (added === 0 && removed === 0) {
    return <p className="px-4 py-6 text-center text-sm text-muted">{emptyNote ?? "No changes to the text."}</p>;
  }

  const render = (r: Row, key: string): React.ReactNode => {
    if (r.type === "fold") {
      if (open.has(r.id)) return r.rows.map((x, k) => render(x, `${key}-${k}`));
      return (
        <button
          key={key}
          type="button"
          onClick={() => setOpen((s) => new Set(s).add(r.id))}
          className="block w-full border-y border-line/60 bg-paper/60 py-1 text-center font-sans text-xs text-muted hover:bg-line/40"
        >
          ⋯ {r.rows.length} unchanged line{r.rows.length === 1 ? "" : "s"} (show)
        </button>
      );
    }
    return (
      <div
        key={key}
        className={cx(
          "grid grid-cols-[2.5rem_2.5rem_1rem_1fr]",
          r.type === "add" && "bg-ok-wash text-ok",
          r.type === "del" && "bg-danger-wash text-danger",
        )}
      >
        <span className="select-none pr-1 text-right text-muted/70">{r.oldNo ?? ""}</span>
        <span className="select-none pr-1 text-right text-muted/70">{r.newNo ?? ""}</span>
        <span className="select-none text-center" aria-hidden="true">
          {r.type === "add" ? "+" : r.type === "del" ? "−" : ""}
        </span>
        <span className={cx("whitespace-pre-wrap break-all pr-2", r.type === "del" && "line-through decoration-danger/40")}>
          <span className="sr-only">{r.type === "add" ? "Added: " : r.type === "del" ? "Removed: " : ""}</span>
          {r.text || " "}
        </span>
      </div>
    );
  };

  return (
    <div>
      <p className="px-3 pb-1.5 text-xs text-muted">
        <span className="font-semibold text-ok">+{added}</span> added ·{" "}
        <span className="font-semibold text-danger">−{removed}</span> removed
      </p>
      <div className="overflow-x-auto font-mono text-[12.5px] leading-5">{rows.map((r, i) => render(r, String(i)))}</div>
    </div>
  );
}
