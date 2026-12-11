"use client";

/** Talks to the spelling worker, remembering every answer. */
export class Speller {
  private worker: Worker;
  private known = new Map<string, boolean>();
  private waiting = new Map<number, (v: unknown) => void>();
  private next = 1;
  readonly ready: Promise<void>;

  constructor(
    readonly lang: string,
    words: string[],
  ) {
    this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    let done: () => void;
    let fail: (e: Error) => void;
    this.ready = new Promise<void>((res, rej) => {
      done = res;
      fail = rej;
    });
    this.worker.onmessage = (e: MessageEvent) => {
      const m = e.data;
      if (m.type === "ready") done();
      else if (m.type === "error") fail(new Error(m.message));
      else if (m.type === "checked") this.waiting.get(m.id)?.(m.bad);
      else if (m.type === "suggestions") this.waiting.get(m.id)?.(m.list);
      if (m.id) this.waiting.delete(m.id);
    };
    this.worker.postMessage({ type: "load", lang, words });
    for (const w of words) this.known.set(w, true);
  }

  private ask<T>(msg: object): Promise<T> {
    const id = this.next++;
    return new Promise<T>((resolve) => {
      this.waiting.set(id, resolve as (v: unknown) => void);
      this.worker.postMessage({ ...msg, id });
    });
  }

  /** Words (from `words`) that are misspelt. Answers from memory when it can. */
  async misspelt(words: string[]): Promise<Set<string>> {
    const unknown = [...new Set(words.filter((w) => !this.known.has(w)))];
    if (unknown.length) {
      const bad = new Set(await this.ask<string[]>({ type: "check", words: unknown }));
      for (const w of unknown) this.known.set(w, !bad.has(w));
    }
    return new Set(words.filter((w) => this.known.get(w) === false));
  }

  isKnownBad(word: string) {
    return this.known.get(word) === false;
  }

  suggest(word: string) {
    return this.ask<string[]>({ type: "suggest", word });
  }

  add(word: string) {
    this.known.set(word, true);
    this.worker.postMessage({ type: "add", word });
  }

  destroy() {
    this.worker.terminate();
    for (const r of this.waiting.values()) r([]);
    this.waiting.clear();
  }
}
