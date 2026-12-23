/**
 * Comparing the marks of two versions of a document whose text is the
 * same, and putting one version's marks back.
 *
 * A format command changes marks and nothing else, so the document
 * before it and the document after it hold the same characters at the
 * same positions. That makes two things cheap: saying exactly which
 * characters a command touched (a format narrowed by "Highlight
 * underlined text only" touches fewer than were selected), and undoing
 * a command by its effect instead of through the undo history, which
 * hover select uses to move the end of a span after it was formatted.
 */
import type { Mark, Node as PMNode } from 'prosemirror-model';
import type { Transaction } from 'prosemirror-state';

export interface MarkChange {
  from: number;
  to: number;
  /** Marks `after` has here that `before` did not. */
  added: Mark[];
  /** Marks `before` had here that `after` does not. */
  removed: Mark[];
}

interface Run {
  from: number;
  to: number;
  marks: readonly Mark[];
}

function textRuns(doc: PMNode, from: number, to: number): Run[] {
  const out: Run[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText) return true;
    const lo = Math.max(from, pos);
    const hi = Math.min(to, pos + node.nodeSize);
    if (hi > lo) out.push({ from: lo, to: hi, marks: node.marks });
    return false;
  });
  return out;
}

/** Whether two documents hold the same text at the same positions
 *  between `from` and `to`. */
export function sameText(before: PMNode, after: PMNode, from: number, to: number): boolean {
  if (before === after) return true;
  if (before.content.size !== after.content.size) return false;
  if (from < 0 || to > after.content.size) return false;
  return before.textBetween(from, to, '\n', '\0') === after.textBetween(from, to, '\n', '\0');
}

/**
 * Where the marks of `after` differ from those of `before` between
 * `from` and `to`, as runs in document order. Null when the two do not
 * hold the same text there, since positions then mean different
 * characters.
 */
export function markDiff(before: PMNode, after: PMNode, from: number, to: number): MarkChange[] | null {
  if (!sameText(before, after, from, to)) return null;
  if (before === after) return [];
  const a = textRuns(before, from, to);
  const b = textRuns(after, from, to);
  const out: MarkChange[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const x = a[i]!;
    const y = b[j]!;
    const lo = Math.max(x.from, y.from);
    const hi = Math.min(x.to, y.to);
    if (hi > lo && x.marks !== y.marks) {
      const added = y.marks.filter((m) => !x.marks.some((n) => n.eq(m)));
      const removed = x.marks.filter((m) => !y.marks.some((n) => n.eq(m)));
      if (added.length > 0 || removed.length > 0) {
        const last = out[out.length - 1];
        if (last && last.to === lo && sameMarks(last.added, added) && sameMarks(last.removed, removed)) last.to = hi;
        else out.push({ from: lo, to: hi, added, removed });
      }
    }
    if (x.to <= y.to) i++;
    if (y.to <= x.to) j++;
  }
  return out;
}

function sameMarks(a: readonly Mark[], b: readonly Mark[]): boolean {
  return a.length === b.length && a.every((m, k) => m.eq(b[k]!));
}

/** The changed positions as merged ranges, whatever changed in them. */
export function changedRanges(changes: readonly MarkChange[]): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (const c of changes) {
    const last = out[out.length - 1];
    if (last && last.to === c.from) last.to = c.to;
    else out.push({ from: c.from, to: c.to });
  }
  return out;
}

/**
 * Add steps to `tr` that give the text between `from` and `to` the
 * marks it has in `before`. False, with `tr` untouched, when `before`
 * and the transaction's document do not hold the same text there.
 */
export function restoreMarks(tr: Transaction, before: PMNode, from: number, to: number): boolean {
  const changes = markDiff(before, tr.doc, from, to);
  if (changes === null) return false;
  // Removals before additions: a mark being put back may exclude one
  // being taken off, and this order leaves exactly the marks `before`
  // had.
  for (const c of changes) for (const m of c.added) tr.removeMark(c.from, c.to, m);
  for (const c of changes) for (const m of c.removed) tr.addMark(c.from, c.to, m);
  return true;
}

/** The textblocks a span touches, as one range: the reach of a format
 *  command run on that span. */
export function blocksAround(doc: PMNode, from: number, to: number): { from: number; to: number } {
  const size = doc.content.size;
  const $from = doc.resolve(Math.max(0, Math.min(size, from)));
  const $to = doc.resolve(Math.max(0, Math.min(size, to)));
  return {
    from: $from.parent.isTextblock ? $from.start() : $from.pos,
    to: $to.parent.isTextblock ? $to.end() : $to.pos,
  };
}
