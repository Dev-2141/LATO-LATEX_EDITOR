"use client";

// Spell checking inside Inkwell: misspelt words in the prose get a wavy
// underline; right-click one for suggestions. Words are checked by a Web
// Worker (lib/spell), only in and around the visible part of the document.

import { StateEffect, StateField, type Extension, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { nonProseRanges, proseWords } from "@/lib/spell/extract";
import type { Speller } from "@/lib/spell/client";

export type SpellMenu = { from: number; to: number; word: string; x: number; y: number };

const setMisspelt = StateEffect.define<{ doc: Text; ranges: Array<{ from: number; to: number }> }>();
/** Ask the checker to look again (language changed, a word was added). */
export const respell = StateEffect.define<null>();

const misspeltMark = Decoration.mark({ class: "cm-misspelt" });

const misspeltField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setMisspelt)) {
        // Results for an older text are dropped; the plugin asks again.
        if (e.value.doc !== tr.state.doc) continue;
        deco = Decoration.set(e.value.ranges.map((r) => misspeltMark.range(r.from, r.to)));
      }
      if (e.is(respell)) deco = Decoration.none;
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const MAX_DOC = 2_500_000;

export function spellcheck(getSpeller: () => Speller | null, onMenu: (m: SpellMenu) => void): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      timer: ReturnType<typeof setTimeout> | null = null;
      skipFor: Text | null = null;
      skip: Array<[number, number]> = [];
      run = 0;

      constructor(readonly view: EditorView) {
        this.schedule(50);
      }

      update(u: ViewUpdate) {
        const again = u.transactions.some((tr) => tr.effects.some((e) => e.is(respell)));
        if (u.docChanged || u.viewportChanged || again) this.schedule(again ? 0 : 350);
      }

      schedule(ms: number) {
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.check(), ms);
      }

      async check() {
        const speller = getSpeller();
        const view = this.view;
        const doc = view.state.doc;
        if (!speller || doc.length > MAX_DOC) {
          if (view.state.field(misspeltField).size) view.dispatch({ effects: setMisspelt.of({ doc, ranges: [] }) });
          return;
        }
        const run = ++this.run;
        const text = doc.toString();
        if (this.skipFor !== doc) {
          this.skip = nonProseRanges(text);
          this.skipFor = doc;
        }
        // The visible part plus a margin, so scrolling a little shows results at once.
        const words = [];
        for (const r of view.visibleRanges) {
          words.push(...proseWords(text, this.skip, Math.max(0, r.from - 3000), Math.min(text.length, r.to + 3000)));
        }
        try {
          await speller.ready;
          const bad = await speller.misspelt(words.map((w) => w.word));
          if (run !== this.run || view.state.doc !== doc) return;
          const seen = new Set<number>();
          const ranges = words
            .filter((w) => bad.has(w.word) && !seen.has(w.from) && seen.add(w.from))
            .sort((a, b) => a.from - b.from)
            .map((w) => ({ from: w.from, to: w.to }));
          view.dispatch({ effects: setMisspelt.of({ doc, ranges }) });
        } catch {
          /* dictionary failed to load: no underlines */
        }
      }

      destroy() {
        if (this.timer) clearTimeout(this.timer);
      }
    },
  );

  const menu = EditorView.domEventHandlers({
    contextmenu(e, view) {
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos === null) return false;
      let hit: { from: number; to: number } | null = null;
      view.state.field(misspeltField).between(pos, pos, (from, to) => {
        hit = { from, to };
        return false;
      });
      if (!hit) return false;
      const { from, to } = hit;
      e.preventDefault();
      onMenu({ from, to, word: view.state.sliceDoc(from, to), x: e.clientX, y: e.clientY });
      return true;
    },
  });

  return [misspeltField, plugin, menu];
}
