// Text changes as Yjs operations.
import * as Y from "yjs";
import { diffLines } from "diff";

/**
 * The smallest set of edits that turns `from` into `to`, as
 * [index, deleteCount, insertText] in descending index order (so they can be
 * applied one after another without shifting each other).
 */
export function textEdits(from, to) {
  if (from === to) return [];
  let start = 0;
  const max = Math.min(from.length, to.length);
  while (start < max && from.charCodeAt(start) === to.charCodeAt(start)) start++;
  let endA = from.length;
  let endB = to.length;
  while (endA > start && endB > start && from.charCodeAt(endA - 1) === to.charCodeAt(endB - 1)) {
    endA--;
    endB--;
  }
  const a = from.slice(start, endA);
  const b = to.slice(start, endB);
  // Large changes: one replace. Otherwise line-level edits keep more of the
  // untouched text (and the people typing in it) in place.
  if (a.length + b.length > 400_000 || !a.includes("\n") || !b.includes("\n")) {
    return [[start, a.length, b]];
  }
  const edits = [];
  let pos = start;
  let pendingDel = 0;
  let pendingIns = "";
  let pendingAt = pos;
  const flush = () => {
    if (pendingDel || pendingIns) edits.push([pendingAt, pendingDel, pendingIns]);
    pendingDel = 0;
    pendingIns = "";
  };
  for (const part of diffLines(a, b)) {
    if (part.added) {
      if (!pendingDel && !pendingIns) pendingAt = pos;
      pendingIns += part.value;
    } else if (part.removed) {
      if (!pendingDel && !pendingIns) pendingAt = pos;
      pendingDel += part.value.length;
      pos += part.value.length;
    } else {
      flush();
      pos += part.value.length;
    }
  }
  flush();
  return edits.reverse();
}

export function applyText(ytext, to, origin) {
  const edits = textEdits(ytext.toString(), to);
  if (edits.length === 0) return false;
  ytext.doc.transact(() => {
    for (const [index, del, ins] of edits) {
      if (del) ytext.delete(index, del);
      if (ins) ytext.insert(index, ins);
    }
  }, origin);
  return true;
}

/**
 * Three-way merge: `baseState` is the shared state the database last saw;
 * `theirs` is text someone wrote outside the live session (a restore, an
 * upload). Their change is replayed on a copy of the base state and merged
 * into the live document, so live edits made since then are kept.
 */
export function mergeOutsideChange(doc, baseState, theirs, origin) {
  const copy = new Y.Doc();
  if (baseState) Y.applyUpdate(copy, baseState);
  const before = Y.encodeStateVector(copy);
  const changed = applyText(copy.getText("content"), theirs, "outside");
  if (!changed) {
    copy.destroy();
    return false;
  }
  const update = Y.encodeStateAsUpdate(copy, before);
  copy.destroy();
  Y.applyUpdate(doc, update, origin);
  return true;
}
