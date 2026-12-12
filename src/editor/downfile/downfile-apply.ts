/**
 * Applying a Downfile change to your copy: one transaction per change,
 * so each is one undo step.
 *
 *   added    → the canon's items are inserted after the item of yours
 *              that precedes them in the canon;
 *   removed  → your items are deleted (never done in bulk);
 *   changed / format → your item is replaced by the canon's, or, with
 *              `keep-both`, the canon's is inserted after yours;
 *   moved    → your items are moved to where the canon has them.
 *
 * Canon content keeps its permanent ids when it is copied in, so the
 * next comparison pairs it by id. With `keep-both` the id stays with
 * the canon's version and your old version gets a new one: the pair is
 * then identical, and your old version shows as "only in your copy".
 */

import { Fragment, type Node as PMNode } from 'prosemirror-model';
import type { EditorState, Transaction } from 'prosemirror-state';
import { newHeadingId, schema } from '../../schema/index.js';
import type { DownfileChange, DownfileDiff } from './downfile-diff.js';

export type AcceptMode = 'replace' | 'keep-both';

/** Where a node keeps its permanent id: on itself (a heading) or on its
 *  first child (a card's tag, an analytic). -1 when it has none. */
function idPos(doc: PMNode, pos: number): number {
  const node = doc.nodeAt(pos);
  if (!node) return -1;
  if (typeof (node.attrs as { id?: unknown }).id === 'string') return pos;
  const first = node.firstChild;
  return first && typeof (first.attrs as { id?: unknown }).id === 'string' ? pos + 1 : -1;
}

/** The transaction that applies `change`, or null when it no longer
 *  fits the document (the caller compares again and retries). */
export function acceptChange(
  state: EditorState,
  fromDoc: PMNode,
  diff: DownfileDiff,
  change: DownfileChange,
  mode: AcceptMode = 'replace',
): Transaction | null {
  const tr = state.tr;
  const doc = state.doc;
  const canonNodes = (): PMNode[] => change.from.map((i) => fromDoc.child(diff.from[i]!.child));
  const placeAfter = (): number => (change.after === -1 ? 0 : diff.to[change.after]!.end);
  try {
    if (change.kind === 'added') {
      tr.insert(placeAfter(), Fragment.from(canonNodes()));
    } else if (change.kind === 'removed') {
      const start = diff.to[change.to[0]!]!.pos;
      const end = diff.to[change.to[change.to.length - 1]!]!.end;
      if (start === 0 && end === doc.content.size) tr.replaceWith(0, end, schema.nodes['paragraph']!.create());
      else tr.delete(start, end);
    } else if (change.kind === 'changed' || change.kind === 'format') {
      const mine = diff.to[change.to[0]!]!;
      const canon = canonNodes()[0]!;
      if (mode === 'keep-both') {
        const at = idPos(doc, mine.pos);
        if (at >= 0) tr.setNodeAttribute(at, 'id', newHeadingId());
        tr.insert(mine.end, canon);
      } else {
        tr.replaceWith(mine.pos, mine.end, canon);
      }
    } else {
      // moved
      const first = diff.to[change.to[0]!]!;
      const last = diff.to[change.to[change.to.length - 1]!]!;
      const nodes: PMNode[] = [];
      for (let c = first.child; c <= last.child; c++) nodes.push(doc.child(c));
      const target = placeAfter();
      if (target > first.pos && target < last.end) return null;
      tr.delete(first.pos, last.end);
      tr.insert(tr.mapping.map(target), Fragment.from(nodes));
    }
  } catch {
    return null;
  }
  return tr.docChanged ? tr.scrollIntoView() : null;
}
