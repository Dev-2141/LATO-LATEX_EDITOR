"use client";

import { useEffect, useRef, useState } from "react";
import type { SpellMenu as Menu } from "./spell-extension";

/** Right-click menu on a misspelt word: suggestions, add to dictionary, ignore. */
export function SpellMenu({
  menu,
  suggest,
  canEdit,
  onReplace,
  onAdd,
  onIgnore,
  onClose,
}: {
  menu: Menu;
  suggest(word: string): Promise<string[]>;
  canEdit: boolean;
  onReplace(text: string): void;
  onAdd(): void;
  onIgnore(): void;
  onClose(): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [list, setList] = useState<string[] | null>(null);

  useEffect(() => {
    let live = true;
    void suggest(menu.word).then((l) => live && setList(l));
    return () => {
      live = false;
    };
  }, [menu.word, suggest]);

  // Place it at the pointer, kept on screen (CSSOM, allowed by the CSP).
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    el.style.left = `${Math.min(menu.x, window.innerWidth - w - 8)}px`;
    el.style.top = `${Math.min(menu.y, window.innerHeight - h - 8)}px`;
    el.querySelector<HTMLElement>("button")?.focus();
  }, [menu, list]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onClose();
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("scroll", onClose, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("scroll", onClose, true);
    };
  }, [onClose]);

  const item = "block w-full rounded-lg px-3 py-1.5 text-left text-sm hover:bg-line/50 focus:bg-line/50 focus:outline-none";
  return (
    <div
      ref={box}
      role="menu"
      aria-label={`Spelling of ${menu.word}`}
      className="glass fixed z-50 min-w-52 rounded-xl border border-white/60 bg-paper/95 p-1.5 shadow-xl shadow-ink/20 ring-1 ring-line/60"
    >
      {canEdit ? (
        list === null ? (
          <p className="px-3 py-1.5 text-sm text-muted">Looking for suggestions…</p>
        ) : list.length === 0 ? (
          <p className="px-3 py-1.5 text-sm text-muted">No suggestions</p>
        ) : (
          list.map((s) => (
            <button key={s} type="button" role="menuitem" className={`${item} font-semibold`} onClick={() => onReplace(s)}>
              {s}
            </button>
          ))
        )
      ) : null}
      <div className="my-1 h-px bg-line/70" />
      <button type="button" role="menuitem" className={item} onClick={onAdd}>
        Add “{menu.word}” to my dictionary
      </button>
      <button type="button" role="menuitem" className={item} onClick={onIgnore}>
        Ignore for now
      </button>
    </div>
  );
}
