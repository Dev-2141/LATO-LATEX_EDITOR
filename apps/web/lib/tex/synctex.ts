/**
 * Jump-link: reads the SyncTeX file that Forge produces next to the PDF and
 * answers two questions:
 *   - forward: "where in the PDF is line N of file F?"
 *   - reverse: "which source line made the text at this spot of the PDF?"
 *
 * The SyncTeX format is plain text, one record per line. Positions are in
 * TeX scaled points measured from the top-left corner of the page; we turn
 * them into PDF points (1/72 inch), which is what the PDF viewer uses at
 * scale 1. Only records from the project's own files are kept, so clicks
 * never point into class or package files.
 */

export type Rect = { x: number; y: number; w: number; h: number };
export type SyncSpot = { page: number; rects: Rect[] };
export type SourceSpot = { file: string; line: number };

type Box = { x: number; top: number; bottom: number; w: number; tag: number; line: number };
// kind: g = interword glue, $ = math, x = position mark, k = kern
type Leaf = { x: number; y: number; tag: number; line: number; box: number; kind: string };
type Page = { boxes: Box[]; leaves: Leaf[] };

export type SyncIndex = {
  pages: Map<number, Page>;
  /** SyncTeX input tag -> project path, for project files only. */
  files: Map<number, string>;
};

const SP_PER_BP = 65781.76; // 65536 sp per TeX pt, 72.27 TeX pt per inch, 72 bp per inch

function normalise(path: string): string {
  let p = path.replace(/\\/g, "/").replace(/\/\.\//g, "/");
  while (p.startsWith("./")) p = p.slice(2);
  return p;
}

/** Maps a path as TeX wrote it to one of the project's own paths, or null. */
export function matchProjectPath(texPath: string, projectPaths: string[]): string | null {
  const p = normalise(texPath);
  let best: string | null = null;
  for (const candidate of projectPaths) {
    for (const c of [candidate, candidate.replace(/\.tex$/, "")]) {
      if (p === c || p.endsWith("/" + c) || p === c + ".tex" || p.endsWith("/" + c + ".tex")) {
        if (!best || candidate.length > best.length) best = candidate;
      }
    }
  }
  return best;
}

/** Parses an unpacked .synctex file. */
export function parseSynctex(text: string, projectPaths: string[]): SyncIndex {
  const files = new Map<number, string>();
  const pages = new Map<number, Page>();
  let unit = 1;
  let mag = 1000;
  let xOff = 0;
  let yOff = 0;
  const toBp = (v: number, off: number) => ((v * unit + off) * mag) / 1000 / SP_PER_BP;

  let page: Page | null = null;
  const stack: number[] = []; // open hbox ids (-1 for vboxes)

  // tag,line[,column]:x,y[:W,H,D]
  const REC = /^(-?\d+),(-?\d+)(?:,-?\d+)?:(-?\d+),(-?\d+)(?::(-?\d+),(-?\d+),(-?\d+))?/;

  let start = 0;
  const n = text.length;
  while (start < n) {
    let end = text.indexOf("\n", start);
    if (end === -1) end = n;
    const line = text.slice(start, end);
    start = end + 1;
    if (!line) continue;
    const c = line[0];

    if (c === "I" && line.startsWith("Input:")) {
      const rest = line.slice(6);
      const colon = rest.indexOf(":");
      const tag = Number(rest.slice(0, colon));
      const path = matchProjectPath(rest.slice(colon + 1), projectPaths);
      if (path && Number.isFinite(tag)) files.set(tag, path);
      continue;
    }
    if (!page) {
      if (line.startsWith("Unit:")) unit = Number(line.slice(5)) || 1;
      else if (line.startsWith("Magnification:")) mag = Number(line.slice(14)) || 1000;
      else if (line.startsWith("X Offset:")) xOff = Number(line.slice(9)) || 0;
      else if (line.startsWith("Y Offset:")) yOff = Number(line.slice(9)) || 0;
    }

    if (c === "{") {
      const num = Number(line.slice(1));
      page = pages.get(num) ?? { boxes: [], leaves: [] };
      pages.set(num, page);
      stack.length = 0;
      continue;
    }
    if (c === "}") {
      page = null;
      continue;
    }
    if (!page) continue;
    if (c === ")" || c === "]") {
      stack.pop();
      continue;
    }

    const kind = c === "x" || c === "k" || c === "g" || c === "$" || c === "h" || c === "v" || c === "(" || c === "[" ? c : null;
    if (!kind) continue;
    const m = REC.exec(line.slice(1));
    if (!m) {
      if (kind === "(" || kind === "[") stack.push(-1);
      continue;
    }
    const tag = Number(m[1]);
    const ln = Number(m[2]);
    const x = toBp(Number(m[3]), xOff);
    const y = toBp(Number(m[4]), yOff);

    if (kind === "(" || kind === "h") {
      const w = m[5] ? toBp(Number(m[5]), 0) : 0;
      const h = m[6] ? toBp(Number(m[6]), 0) : 0;
      const d = m[7] ? toBp(Number(m[7]), 0) : 0;
      page.boxes.push({ x, top: y - h, bottom: y + d, w, tag, line: ln });
      if (kind === "(") stack.push(page.boxes.length - 1);
      continue;
    }
    if (kind === "[") {
      stack.push(-1);
      continue;
    }
    if (kind === "v") continue;
    let box = -1;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i] >= 0) {
        box = stack[i];
        break;
      }
    }
    page.leaves.push({ x, y, tag, line: ln, box, kind });
  }

  // Inputs can be listed after the content (e.g. the .aux file), so leaves
  // are filtered once all tags are known.
  for (const p of pages.values()) p.leaves = p.leaves.filter((l) => files.has(l.tag));
  return { pages, files };
}

/** Forward search: the spot in the PDF for a source line. */
export function forwardSearch(index: SyncIndex, file: string, line: number): SyncSpot | null {
  const tags = [...index.files].filter(([, p]) => p === file).map(([t]) => t);
  if (tags.length === 0) return null;
  const tagSet = new Set(tags);

  // The exact line first, then the nearest following lines (a blank line or
  // a comment makes nothing), then the nearest earlier ones.
  const tries: number[] = [line];
  for (let d = 1; d <= 40; d++) tries.push(line + d);
  for (let d = 1; d <= 40; d++) tries.push(line - d);

  const pageNums = [...index.pages.keys()].sort((a, b) => a - b);
  for (const target of tries) {
    if (target < 1) continue;
    // A line can leave marks on several pages: a page footer made while TeX
    // was reading it, or a paragraph that breaks across pages. Show the page
    // with the most of its text (the first such page on a tie).
    let bestPage = -1;
    let bestHits: Leaf[] = [];
    for (const num of pageNums) {
      const page = index.pages.get(num)!;
      const hits = page.leaves.filter(
        (l) => l.line === target && tagSet.has(l.tag) && (l.box < 0 || page.boxes[l.box].bottom - page.boxes[l.box].top > 1),
      );
      if (hits.length > bestHits.length) {
        bestHits = hits;
        bestPage = num;
      }
    }
    if (bestPage < 0) continue;
    const page = index.pages.get(bestPage)!;
    const rects: Rect[] = [];
    const seen = new Set<number>();
    for (const l of bestHits) {
      if (l.box >= 0) {
        if (seen.has(l.box)) continue;
        seen.add(l.box);
        const b = page.boxes[l.box];
        rects.push({ x: b.x, y: b.top, w: Math.max(b.w, 4), h: Math.max(b.bottom - b.top, 8) });
      } else {
        rects.push({ x: l.x - 2, y: l.y - 9, w: 40, h: 11 });
      }
      if (rects.length >= 24) break;
    }
    return { page: bestPage, rects: mergeRects(rects) };
  }
  return null;
}

// Nested boxes of the same line (a word inside a line) collapse into the outer one.
function mergeRects(rects: Rect[]): Rect[] {
  return rects.filter(
    (r, i) =>
      !rects.some(
        (o, j) =>
          j !== i &&
          o.x <= r.x + 0.01 &&
          o.y <= r.y + 0.01 &&
          o.x + o.w >= r.x + r.w - 0.01 &&
          o.y + o.h >= r.y + r.h - 0.01 &&
          (o.w * o.h > r.w * r.h || j < i),
      ),
  );
}

/** Reverse search: the source line behind a point on a PDF page (in PDF points from the top-left). */
export function reverseSearch(index: SyncIndex, pageNum: number, x: number, y: number): SourceSpot | null {
  const page = index.pages.get(pageNum);
  if (!page || page.leaves.length === 0) return null;

  // The smallest line box that contains the point. A click in the margin
  // uses the nearest box on the same height.
  const pad = 1.5;
  let best = -1;
  let bestArea = Infinity;
  page.boxes.forEach((b, i) => {
    if (x >= b.x - pad && x <= b.x + b.w + pad && y >= b.top - pad && y <= b.bottom + pad) {
      const area = Math.max(b.w, 0.1) * Math.max(b.bottom - b.top, 0.1);
      if (area < bestArea) {
        bestArea = area;
        best = i;
      }
    }
  });
  let cx = x;
  if (best < 0) {
    let bestGap = Infinity;
    page.boxes.forEach((b, i) => {
      if (y < b.top - pad || y > b.bottom + pad || b.w <= 0) return;
      const gap = x < b.x ? b.x - x : x > b.x + b.w ? x - b.x - b.w : 0;
      if (gap < bestGap || (gap === bestGap && best >= 0 && b.w * (b.bottom - b.top) < page.boxes[best].w * (page.boxes[best].bottom - page.boxes[best].top))) {
        bestGap = gap;
        best = i;
      }
    });
    if (best >= 0) cx = Math.min(Math.max(x, page.boxes[best].x), page.boxes[best].x + page.boxes[best].w);
  }

  if (best >= 0) {
    const b = page.boxes[best];
    const all = page.leaves.filter((l) => l.x >= b.x - 0.5 && l.x <= b.x + b.w + 0.5 && l.y >= b.top - 0.5 && l.y <= b.bottom + 0.5);
    // Interword spaces and math say most reliably which line a word came
    // from; the other marks can carry the line that ended the paragraph.
    // Glue at the very start or end of a line is indentation or paragraph
    // fill, which TeX tags with the line that ended the paragraph.
    // Interword glue and math are the most reliable marks (LuaTeX tags its
    // other marks with the line it was reading when the page was shipped);
    // pdfTeX with T1 fonts writes no glue marks, so then all marks are used.
    const strong = all.filter((l) => (l.kind === "g" || l.kind === "$") && l.x > b.x + 0.5 && l.x < b.x + b.w - 0.5);
    const inside = (strong.length > 0 ? strong : all.filter((l) => l.kind !== "g")).sort((p, q) => p.x - q.x);
    if (inside.length > 0) {
      // The last mark at or before the click, else the leftmost one…
      let at = 0;
      for (let i = 0; i < inside.length; i++) if (inside[i].x <= cx + 0.5) at = i;
      // …then a vote among it and its neighbours, because single marks
      // (the first word of a paragraph, the last one) can carry the line
      // where the paragraph ended rather than where the word is.
      const votes = new Map<string, { n: number; leaf: Leaf }>();
      for (let i = Math.max(0, at - 1); i <= Math.min(inside.length - 1, at + 2); i++) {
        const l = inside[i];
        const key = `${l.tag}:${l.line}`;
        const v = votes.get(key) ?? { n: 0, leaf: l };
        v.n += i === at ? 1.5 : 1;
        votes.set(key, v);
      }
      const pick = [...votes.values()].sort((p, q) => q.n - p.n)[0].leaf;
      return { file: index.files.get(pick.tag)!, line: pick.line };
    }
  }

  // Nothing under the point: the nearest leaf, measuring lines more than columns.
  let pick = page.leaves[0];
  let bestD = Infinity;
  for (const l of page.leaves) {
    const d = Math.abs(l.y - y) * 3 + Math.abs(l.x - x);
    if (d < bestD) {
      bestD = d;
      pick = l;
    }
  }
  return { file: index.files.get(pick.tag)!, line: pick.line };
}
