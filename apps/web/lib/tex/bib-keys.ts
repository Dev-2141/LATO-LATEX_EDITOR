/**
 * Pulls citation keys (and a short title) out of .bib text for \cite{…}
 * suggestions. Tolerant of messy files; never throws. Pure function.
 */
export type BibKey = { key: string; detail?: string };

const ENTRY = /@([a-zA-Z]+)\s*[{(]\s*([^\s,{}()"#%'=]+)\s*,/g;
const SKIP = new Set(["string", "comment", "preamble"]);

export function bibKeys(text: string, limit = 5000): BibKey[] {
  const out: BibKey[] = [];
  const seen = new Set<string>();
  ENTRY.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ENTRY.exec(text)) && out.length < limit) {
    if (SKIP.has(m[1].toLowerCase()) || seen.has(m[2])) continue;
    seen.add(m[2]);
    // Look ahead a little for the title, for a friendlier suggestion list.
    const chunk = text.slice(m.index, m.index + 1500);
    const title = /\btitle\s*=\s*[{"]\s*\{?([^}"]{1,80})/i.exec(chunk)?.[1]?.replace(/\s+/g, " ").trim();
    out.push({ key: m[2], detail: title || m[1].toLowerCase() });
  }
  return out;
}
