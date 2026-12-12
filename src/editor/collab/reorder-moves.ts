/**
 * How many list moves will this edit cost a co-editing session?
 *
 * In a session a reorder (a section drag, Alphabetize) is written to
 * the shared document as moves, one undo step each (the binding's
 * cardmirrorMove), and a session can undo only so many at once
 * (SESSION_MAX_REORDER_MOVES in collab-ui.ts). The binding knows the
 * exact count, but only while it is writing, which is after the edit
 * has been applied. To ASK the user before a reorder too large to undo,
 * the count has to come from the two documents alone.
 *
 * This mirrors the binding's plan for a PURE reorder of the top-level
 * nodes (cardmirrorDetectReorder): the nodes on a longest increasing
 * run of the permutation stay put and every other node is one move, so
 * the count is the reordered span minus its longest increasing
 * subsequence. Anything else answers 0 and is left to the binding,
 * which still refuses to record an oversize reorder and says so after
 * the fact: an edit that also adds or removes top-level nodes, and a
 * reorder inside a nested container (never large in practice).
 * tests/collab/move-undo-group.test.ts pins this against the binding's
 * own count.
 */

import type { Node as PMNode } from 'prosemirror-model';
import { HEADING_TYPE_NAMES } from '../../schema/ids.js';

/** What identifies a top-level node across the edit: the node object
 *  (a move keeps it), else its heading id (a heading's own, a card's
 *  tag's). */
function headId(n: PMNode): string | null {
  const head = HEADING_TYPE_NAMES.has(n.type.name) ? n : n.firstChild;
  const id = head && HEADING_TYPE_NAMES.has(head.type.name) ? head.attrs['id'] : null;
  return typeof id === 'string' && id ? id : null;
}

/** Length of the longest strictly increasing subsequence. */
function longestIncreasing(seq: readonly number[]): number {
  const tails: number[] = [];
  for (const x of seq) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid]! < x) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = x;
  }
  return tails.length;
}

/**
 * Moves a session will make for `before` → `after`, when the edit is a
 * pure reorder of top-level nodes; 0 otherwise. Linear for an ordinary
 * edit (it stops at "not a reorder" after one pass).
 */
export function plannedReorderMoves(before: PMNode, after: PMNode): number {
  const n = before.childCount;
  if (n !== after.childCount || n < 2) return 0;
  let left = 0;
  while (left < n && before.child(left) === after.child(left)) left++;
  if (left === n) return 0;
  let right = 0;
  while (right < n - left && before.child(n - 1 - right) === after.child(n - 1 - right)) right++;
  const span = n - left - right;
  if (span < 2) return 0;
  const byObject = new Map<PMNode, number>();
  const byId = new Map<string, number>();
  for (let i = 0; i < span; i++) {
    const node = before.child(left + i);
    byObject.set(node, i);
    const id = headId(node);
    if (id !== null) {
      if (byId.has(id)) byId.set(id, -1); // ambiguous: never match on it
      else byId.set(id, i);
    }
  }
  const order: number[] = [];
  const used = new Set<number>();
  for (let j = 0; j < span; j++) {
    const node = after.child(left + j);
    let i = byObject.get(node);
    if (i === undefined) {
      const id = headId(node);
      const hit = id !== null ? byId.get(id) : undefined;
      if (hit === undefined || hit < 0) return 0; // something new: not a pure reorder
      i = hit;
    }
    if (used.has(i)) return 0;
    used.add(i);
    order.push(i);
  }
  return span - longestIncreasing(order);
}
