/// <reference lib="webworker" />
// Spell checking off the main thread: loading a dictionary takes 0.1–1 s.
import nspell from "nspell";

type Msg =
  | { type: "load"; lang: string; words: string[] }
  | { type: "add"; word: string }
  | { type: "check"; id: number; words: string[] }
  | { type: "suggest"; id: number; word: string };

const LANGS = new Set(["en-US", "en-GB", "es", "nl"]);
let speller: ReturnType<typeof nspell> | null = null;
let loading: Promise<void> | null = null;

async function load(lang: string, words: string[]) {
  if (!LANGS.has(lang)) throw new Error("unknown language");
  const [aff, dic] = await Promise.all(
    ["aff", "dic"].map(async (ext) => {
      const res = await fetch(`/dict/${lang}.${ext}`);
      if (!res.ok) throw new Error(`dictionary ${lang}.${ext}: HTTP ${res.status}`);
      return res.text();
    }),
  );
  speller = nspell(aff, dic);
  for (const w of words) speller.add(w);
}

self.onmessage = async (e: MessageEvent<Msg>) => {
  const msg = e.data;
  try {
    if (msg.type === "load") {
      loading = load(msg.lang, msg.words);
      await loading;
      self.postMessage({ type: "ready" });
      return;
    }
    await loading;
    if (!speller) return;
    if (msg.type === "add") speller.add(msg.word);
    else if (msg.type === "check") self.postMessage({ type: "checked", id: msg.id, bad: msg.words.filter((w) => !speller!.correct(w)) });
    else if (msg.type === "suggest") self.postMessage({ type: "suggestions", id: msg.id, list: speller.suggest(msg.word).slice(0, 6) });
  } catch (err) {
    self.postMessage({ type: "error", message: err instanceof Error ? err.message : "spell check failed" });
  }
};
