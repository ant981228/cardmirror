/**
 * Helpers for incremental decoration updates.
 *
 * For very large documents, recomputing decorations across the whole
 * doc on every keystroke is the dominant typing-latency cost. These
 * helpers let a plugin map its existing DecorationSet through a
 * transaction's mapping (cheap) and recompute decorations only for
 * the changed region (small).
 */

import type { Transaction } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import type { Mapping } from 'prosemirror-transform';

/**
 * Compute the union of doc-position ranges affected by a transaction.
 * Returns null if no range is affected (shouldn't happen when
 * `tr.docChanged` is true, but defensive). Range is in the *new* doc's
 * coordinates.
 *
 * Two walks combined:
 *   1. `tr.mapping.maps.forEach` — picks up ranges from Replace /
 *      ReplaceAround steps, where positions actually move.
 *   2. `tr.steps` direct scan — mark steps (AddMark / RemoveMark /
 *      AddNodeMark / RemoveNodeMark) produce identity mappings, so
 *      step (1) misses them entirely. Each such step carries its
 *      own `from` / `to`. We map those forward through subsequent
 *      steps (`tr.mapping.slice(i + 1)`) to land in the final doc.
 *
 * Without step (2), a transaction that ONLY changes marks (e.g., F9
 * stripping `font_size` from a run) registers no changed range, and
 * plugins that depend on this helper (font-size-class) silently skip
 * recomputation.
 */
export function changedRange(tr: Transaction): { from: number; to: number } | null {
  const maps = tr.mapping.maps;
  if (maps.length !== tr.steps.length || hasMirrors(tr.mapping)) return changedRangeBySlices(tr);
  let from = Infinity;
  let to = -Infinity;
  // The steps' own ends, carried forward one map at a time. Mapping is
  // order-preserving, so the least of the mapped ends is the mapped
  // least end: one running pair stands in for a slice per step, and a
  // transaction of many steps (Replace All) costs its length, not its
  // square.
  let runFrom = Infinity;
  let runTo = -Infinity;
  for (let i = 0; i < maps.length; i++) {
    const map = maps[i]!;
    if (runFrom !== Infinity) runFrom = map.map(runFrom, -1);
    if (runTo !== -Infinity) runTo = map.map(runTo, 1);
    map.forEach((_oldFrom, _oldTo, nFrom, nTo) => {
      if (nFrom < from) from = nFrom;
      if (nTo > to) to = nTo;
    });
    const s = tr.steps[i] as unknown as { from?: unknown; to?: unknown };
    if (typeof s.from === 'number' && typeof s.to === 'number') {
      if (s.from < runFrom) runFrom = s.from;
      if (s.to > runTo) runTo = s.to;
    }
  }
  if (runFrom < from) from = runFrom;
  if (runTo > to) to = runTo;
  if (from > to) return null;
  return { from, to };
}

/** Whether a mapping pairs any of its maps as mirrors, as a rebased
 *  transaction's does. A position mapped through such a mapping can be
 *  recovered across a pair, which mapping through the maps one at a
 *  time would not do, so the single-pass helpers here step aside. */
export function hasMirrors(mapping: Mapping): boolean {
  for (let i = 0; i < mapping.maps.length; i++) {
    if (mapping.getMirror(i) !== undefined) return true;
  }
  return false;
}

/** `changedRange` by a mapping slice per step: the definition the
 *  single pass reproduces, kept for mappings it does not handle. */
function changedRangeBySlices(tr: Transaction): { from: number; to: number } | null {
  let from = Infinity;
  let to = -Infinity;
  tr.mapping.maps.forEach((map) => {
    map.forEach((_oldFrom, _oldTo, nFrom, nTo) => {
      if (nFrom < from) from = nFrom;
      if (nTo > to) to = nTo;
    });
  });
  tr.steps.forEach((step, i) => {
    const s = step as unknown as { from?: unknown; to?: unknown };
    if (typeof s.from !== 'number' || typeof s.to !== 'number') return;
    const after = tr.mapping.slice(i + 1);
    const f = after.map(s.from, -1);
    const t = after.map(s.to, 1);
    if (f < from) from = f;
    if (t > to) to = t;
  });
  if (from > to) return null;
  return { from, to };
}

/**
 * The stretch a transaction's replacements cover, in the document
 * before it (`oldFrom`..`oldTo`) and in the document after it
 * (`newFrom`..`newTo`). Null when no step moved or removed anything
 * (a selection change, mark steps only).
 *
 * Positions before `oldFrom` are where they were. Positions after
 * `oldTo` have all moved by the same amount. Everything between lands
 * between `newFrom` and `newTo`.
 *
 * One pass each way, carrying a running pair through the maps, so a
 * transaction of many steps costs its length. (`Mapping.invert()` on a
 * slice inverts the whole mapping, not the slice, so the old ends are
 * carried back through each map's own inverse.)
 */
export function replacedRange(
  tr: Transaction,
): { oldFrom: number; oldTo: number; newFrom: number; newTo: number } | null {
  const maps = tr.mapping.maps;
  if (hasMirrors(tr.mapping)) {
    // A rebased transaction can bring deleted text back in place, which
    // the passes below would not follow. Its replaced stretch is given
    // as everything: true, and a caller only loses a shortcut.
    return tr.docChanged ? { oldFrom: 0, oldTo: tr.before.content.size, newFrom: 0, newTo: tr.doc.content.size } : null;
  }
  let newFrom = Infinity;
  let newTo = -Infinity;
  for (let i = 0; i < maps.length; i++) {
    const map = maps[i]!;
    if (newFrom !== Infinity) newFrom = map.map(newFrom, -1);
    if (newTo !== -Infinity) newTo = map.map(newTo, 1);
    map.forEach((_oldStart, _oldEnd, nStart, nEnd) => {
      if (nStart < newFrom) newFrom = nStart;
      if (nEnd > newTo) newTo = nEnd;
    });
  }
  if (newFrom === Infinity) return null;
  // The same carried backward, through each map's inverse, for where
  // the replaced text was.
  let oldFrom = Infinity;
  let oldTo = -Infinity;
  for (let i = maps.length - 1; i >= 0; i--) {
    const map = maps[i]!;
    if (oldFrom !== Infinity) {
      const back = map.invert();
      oldFrom = back.map(oldFrom, -1);
      oldTo = back.map(oldTo, 1);
    }
    map.forEach((oStart, oEnd) => {
      if (oStart < oldFrom) oldFrom = oStart;
      if (oEnd > oldTo) oldTo = oEnd;
    });
  }
  return { oldFrom, oldTo, newFrom, newTo };
}

/**
 * Expand a doc-position range to the boundaries of the enclosing
 * top-level (depth-1) doc child. This means a typing change inside a
 * card forces recomputation only across that card, not the whole doc.
 *
 * For a range that spans multiple top-level children (e.g. a delete
 * across cards), the result encompasses all of them.
 */
export function expandToTopLevel(
  doc: PMNode,
  from: number,
  to: number,
): { from: number; to: number } {
  const safeFrom = Math.max(0, Math.min(from, doc.content.size));
  const safeTo = Math.max(safeFrom, Math.min(to, doc.content.size));
  const $from = doc.resolve(safeFrom);
  const $to = doc.resolve(safeTo);
  return {
    from: $from.depth >= 1 ? $from.before(1) : 0,
    to: $to.depth >= 1 ? $to.after(1) : doc.content.size,
  };
}
