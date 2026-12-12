/**
 * Hollow slots in a session's shared document, and their removal.
 *
 * Loro's undo of a LIST MOVE puts the moved item back at its old place.
 * When a partner has deleted that item in the meantime there is nothing
 * to put back, and Loro (1.13.9) inserts an empty map there instead: a
 * list entry with no node name, no attributes and no children. Found
 * 2026-12-11 from one drag: A drags a card, B deletes that card, A
 * presses undo. Reproduced against Loro alone (the canary in
 * tests/collab/hollow-entry.test.ts fails when an upgrade fixes it).
 *
 * A hollow slot is not a node, and nothing renders for it. Left in the
 * list it was dangerous: the binding used to fail the WHOLE document
 * build on one, so a machine joining the room got an empty editor, and
 * its first edit — written back as "the document is now this" —
 * replaced the room for everyone. The binding now skips a hollow slot
 * (the loro-prosemirror patch, createNodeFromLoroObj), and this module
 * lets the machine whose undo made one delete it at once, so it never
 * reaches a partner, including a partner on a build that still fails on
 * it.
 *
 * Why deleting is safe: the binding names a map in the same commit that
 * creates it, so a nameless map in a children list is never a node in
 * progress, only this leftover.
 */

import type { LoroDoc } from 'loro-crdt';

const ROOT_DOC_KEY = 'doc';
const CHILDREN_KEY = 'children';
const NODE_NAME_KEY = 'nodeName';

interface ListLike {
  length: number;
  get(index: number): unknown;
  delete(index: number, len: number): void;
}
interface MapLike {
  kind(): string;
  get(key: string): unknown;
}

const isMap = (v: unknown): v is MapLike =>
  !!v && typeof v === 'object' && typeof (v as MapLike).kind === 'function' && (v as MapLike).kind() === 'Map';
const isList = (v: unknown): v is ListLike & { kind(): string } => {
  if (!v || typeof v !== 'object' || typeof (v as { kind?: unknown }).kind !== 'function') return false;
  const kind = (v as { kind(): string }).kind();
  return kind === 'List' || kind === 'MovableList';
};

function sweep(map: MapLike, remove: boolean): number {
  const children = map.get(CHILDREN_KEY);
  if (!isList(children)) return 0;
  let found = 0;
  // Backwards, so a delete does not shift the entries still to visit.
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children.get(i);
    if (!isMap(child)) continue;
    if (typeof child.get(NODE_NAME_KEY) === 'string') {
      found += sweep(child, remove);
      continue;
    }
    found++;
    if (remove) children.delete(i, 1);
  }
  return found;
}

/** How many hollow slots the shared document holds, at any depth. */
export function countHollowEntries(doc: LoroDoc): number {
  return sweep(doc.getMap(ROOT_DOC_KEY) as unknown as MapLike, false);
}

/**
 * Delete every hollow slot and commit under `origin` (one the undo
 * manager excludes, so the cleanup is not an undo step). Returns how
 * many were removed; 0 touches nothing and commits nothing.
 */
export function purgeHollowEntries(doc: LoroDoc, origin: string): number {
  const root = doc.getMap(ROOT_DOC_KEY) as unknown as MapLike;
  if (sweep(root, false) === 0) return 0;
  doc.commit(); // close whatever is open, so the cleanup is its own commit
  const removed = sweep(root, true);
  doc.commit({ origin });
  return removed;
}
