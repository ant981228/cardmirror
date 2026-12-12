// @vitest-environment jsdom
/**
 * Hollow list slots (src/editor/collab/hollow-entries.ts).
 *
 * Found 2026-12-11: A drags a card, B deletes that card, A presses undo.
 * Loro's undo of the move re-inserts an EMPTY entry where the card was.
 * The binding failed the whole document build on it, so a machine
 * joining the room got an empty editor, and its first edit replaced the
 * room for everyone. Pinned:
 *  - the Loro behaviour itself (a canary for a future upgrade);
 *  - the undoing machine removes the slot at once, with a commit that is
 *    not an undo step, and the partner never sees it;
 *  - a document that already holds one (made by a build without the
 *    sweep) still loads whole for a joining machine, and that machine's
 *    first edit keeps everyone's cards and clears the slot;
 *  - machines already in the room keep rendering what arrives with it;
 *  - the same after an Alphabetize (several moves).
 */
import { describe, it, expect } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import { LoroUndoPlugin } from 'loro-prosemirror';
import { LoroDoc, LoroMap, LoroMovableList, UndoManager } from 'loro-crdt';
import { alphabetizeSlots, type SectionSlot } from '../../src/editor/alphabetize-headings.js';
import { createUndoGuard, type UndoGuard } from '../../src/editor/collab/undo-guard.js';
import { countHollowEntries, purgeHollowEntries } from '../../src/editor/collab/hollow-entries.js';
import { createLoroPeers, joinPeerFromBlob, settle, docOf, cardNode, findText, type LoroPeer } from './_loro-helpers.js';

declare global {
  // eslint-disable-next-line no-var
  var __CM_MOVABLE_LIST__: boolean | undefined;
}

interface Rig {
  peers: LoroPeer[];
  guards: UndoGuard[];
  managers: UndoManager[];
}
/** Peers wired as collab-ui wires them. `guarded: false` leaves the undo
 *  guard out of the keypress, as on a build without the sweep. */
async function rig(seed: PMNode, n: number): Promise<Rig> {
  globalThis.__CM_MOVABLE_LIST__ = true;
  const guards: UndoGuard[] = [];
  const managers: UndoManager[] = [];
  const views: Array<EditorView | null> = [];
  const peers = await createLoroPeers(seed, n, (ldoc: LoroDoc) => {
    const um = new UndoManager(ldoc, {});
    const idx = guards.length;
    const g = createUndoGuard({ doc: ldoc, undoManager: um, getView: () => views[idx] ?? null, onBlocked: () => {} });
    guards.push(g);
    managers.push(um);
    return [LoroUndoPlugin({ doc: ldoc as never, undoManager: um }), g.plugin];
  });
  peers.forEach((p, i) => (views[i] = p.view));
  await settle();
  return { peers, guards, managers };
}
async function sync(peers: LoroPeer[]): Promise<void> {
  for (let r = 0; r < 3; r++) {
    const blobs = peers.map((p) => p.exportAll());
    peers.forEach((p) => blobs.forEach((b) => p.import(b)));
    await settle();
  }
}
async function undo(r: Rig, i: number): Promise<void> {
  const v = r.peers[i]!.view;
  expect(r.guards[i]!.undo(v.state, (tr) => v.dispatch(tr), v)).toBe(true);
  await settle(6);
}
const tags = (d: PMNode): string[] => {
  const out: string[] = [];
  d.forEach((n) => out.push(n.firstChild!.textContent));
  return out;
};
function cardRange(d: PMNode, tag: string): { from: number; to: number; node: PMNode } {
  let hit: { from: number; to: number; node: PMNode } | null = null;
  d.forEach((n, pos) => {
    if (n.firstChild?.textContent === tag) hit = { from: pos, to: pos + n.nodeSize, node: n };
  });
  if (!hit) throw new Error(`no card ${tag}`);
  return hit;
}
function deleteCard(v: EditorView, tag: string): void {
  const { from, to } = cardRange(v.state.doc, tag);
  v.dispatch(v.state.tr.delete(from, to));
}
/** One drag: lift the card and drop it at the top (ids kept: a move). */
function dragToTop(v: EditorView, tag: string): void {
  const { from, to, node } = cardRange(v.state.doc, tag);
  v.dispatch(v.state.tr.delete(from, to).insert(0, node));
}
const four = (): PMNode => docOf(...['One', 'Two', 'Three', 'Four'].map((t) => cardNode(t, [`${t} body`])));

/** A room whose shared document holds a hollow slot, as a build without
 *  the sweep leaves it: the raw manager's undo, no guard. */
async function roomWithHollowSlot(): Promise<Rig> {
  const r = await rig(four(), 2);
  const [A, B] = r.peers as [LoroPeer, LoroPeer];
  dragToTop(A.view, 'Three');
  await settle();
  await sync(r.peers);
  deleteCard(B.view, 'Three');
  await settle();
  await sync(r.peers);
  expect(r.managers[0]!.undo()).toBe(true);
  A.ldoc.commit();
  await settle(6);
  await sync(r.peers);
  expect(countHollowEntries(A.ldoc), 'the fixture holds a hollow slot').toBe(1);
  expect(countHollowEntries(B.ldoc)).toBe(1);
  return r;
}

describe('hollow list slots', () => {
  it('canary: Loro still re-inserts an empty entry when undoing a move of a deleted item', () => {
    // When a loro-crdt upgrade makes this fail, the sweep can go.
    const seed = new LoroDoc();
    const list = seed.getMovableList('l');
    for (const name of ['One', 'Two', 'Three']) list.insertContainer(list.length, new LoroMap()).set('name', name);
    seed.commit();
    const a = new LoroDoc();
    const b = new LoroDoc();
    a.import(seed.export({ mode: 'snapshot' }));
    b.import(seed.export({ mode: 'snapshot' }));
    const um = new UndoManager(a, { mergeInterval: 0 });
    a.getMovableList('l').move(2, 0);
    a.commit();
    b.import(a.export({ mode: 'update' }));
    b.getMovableList('l').delete(0, 1);
    b.commit();
    a.import(b.export({ mode: 'update' }));
    expect(um.undo()).toBe(true);
    expect(a.getMovableList('l').toJSON()).toEqual([{ name: 'One' }, { name: 'Two' }, {}]);
  });

  it('the undoing machine removes the slot at once; the partner never holds it', async () => {
    const r = await rig(four(), 2);
    const [A, B] = r.peers as [LoroPeer, LoroPeer];
    dragToTop(A.view, 'Three');
    await settle();
    await sync(r.peers);
    deleteCard(B.view, 'Three');
    await settle();
    await sync(r.peers);
    await undo(r, 0);
    expect(r.guards[0]!.stats.hollowPurged).toBe(1);
    expect(countHollowEntries(A.ldoc)).toBe(0);
    await sync(r.peers);
    expect(countHollowEntries(B.ldoc)).toBe(0);
    expect(tags(A.doc())).toEqual(['One', 'Two', 'Four']);
    expect(A.doc().eq(B.doc())).toBe(true);
    // The cleanup is not an undo step: the next undo is the user's own.
    const at = findText(A.doc(), 'One body').to;
    A.view.dispatch(A.view.state.tr.insertText(' typed', at));
    await settle();
    await undo(r, 0);
    expect(A.doc().textContent).not.toContain('typed');
    expect(tags(A.doc())).toEqual(['One', 'Two', 'Four']);
    // A machine joining now reads a clean room.
    A.ldoc.commit();
    const C = await joinPeerFromBlob(A.ldoc.export({ mode: 'snapshot' }));
    expect(tags(C.doc())).toEqual(['One', 'Two', 'Four']);
    for (const p of [...r.peers, C]) p.destroy();
  });

  it('a room that already holds one loads whole, and a newcomer cannot wipe it', async () => {
    const r = await roomWithHollowSlot();
    const [A, B] = r.peers as [LoroPeer, LoroPeer];
    A.ldoc.commit();
    const C = await joinPeerFromBlob(A.ldoc.export({ mode: 'snapshot' }));
    expect(tags(C.doc()), 'the newcomer sees every card').toEqual(['One', 'Two', 'Four']);
    // Its first edit: the case that used to replace the room.
    C.view.dispatch(C.view.state.tr.insert(0, cardNode('Newcomer', ['newcomer body'])));
    await settle();
    await sync([A, B, C]);
    for (const p of [A, B, C]) expect(tags(p.doc())).toEqual(['Newcomer', 'One', 'Two', 'Four']);
    expect(A.doc().textContent).toContain('Four body');
    expect(countHollowEntries(A.ldoc), "the newcomer's write clears the slot").toBe(0);
    for (const p of [A, B, C]) p.destroy();
  });

  it('machines already in the room keep rendering what arrives alongside it', async () => {
    const r = await roomWithHollowSlot();
    const [A, B] = r.peers as [LoroPeer, LoroPeer];
    expect(tags(B.doc())).toEqual(['One', 'Two', 'Four']);
    // A third peer's edit reaches B while the slot is still in the list.
    A.ldoc.commit();
    const C = await joinPeerFromBlob(A.ldoc.export({ mode: 'snapshot' }));
    const at = findText(C.doc(), 'Two body').to;
    C.view.dispatch(C.view.state.tr.insertText(' «C»', at));
    await settle();
    await sync([A, B, C]);
    expect(B.doc().textContent).toContain('Two body «C»');
    expect(A.doc().eq(B.doc())).toBe(true);
    for (const p of [A, B, C]) p.destroy();
  });

  it('after an Alphabetize: a partner deletes a moved card, undo returns, nothing hollow is left', async () => {
    const names = ['Kilo', 'Delta', 'Hotel', 'Alpha', 'Juliet'];
    const r = await rig(docOf(...names.map((t) => cardNode(t, [`${t} body`]))), 2);
    const [A, B] = r.peers as [LoroPeer, LoroPeer];
    const slots: SectionSlot[] = [];
    A.doc().forEach((n, pos) => slots.push({ from: pos, to: pos + n.nodeSize, text: n.firstChild!.textContent }));
    const tr = A.view.state.tr;
    expect(alphabetizeSlots(tr, slots)).toBe(true);
    A.view.dispatch(tr);
    await settle();
    await sync(r.peers);
    deleteCard(B.view, 'Hotel');
    await settle();
    await sync(r.peers);
    await undo(r, 0);
    await sync(r.peers);
    expect(countHollowEntries(A.ldoc)).toBe(0);
    expect(countHollowEntries(B.ldoc)).toBe(0);
    expect(tags(A.doc())).not.toContain('Hotel');
    expect([...tags(A.doc())].sort()).toEqual(['Alpha', 'Delta', 'Juliet', 'Kilo']);
    expect(A.doc().eq(B.doc())).toBe(true);
    const C = await joinPeerFromBlob((A.ldoc.commit(), A.ldoc.export({ mode: 'snapshot' })));
    expect(tags(C.doc())).toEqual(tags(A.doc()));
    for (const p of [...r.peers, C]) p.destroy();
  });

  it('sweeps at any depth, leaves real nodes alone, and commits nothing when clean', () => {
    const doc = new LoroDoc();
    const root = doc.getMap('doc');
    root.set('nodeName', 'doc');
    const kids = root.setContainer('children', new LoroMovableList());
    const card = kids.insertContainer(0, new LoroMap());
    card.set('nodeName', 'card');
    kids.insertContainer(1, new LoroMap()); // hollow, top level
    const inner = card.setContainer('children', new LoroMovableList());
    inner.insertContainer(0, new LoroMap()).set('nodeName', 'tag');
    inner.insertContainer(1, new LoroMap()); // hollow, nested
    doc.commit();
    expect(countHollowEntries(doc)).toBe(2);
    expect(purgeHollowEntries(doc, 'test-origin')).toBe(2);
    expect(countHollowEntries(doc)).toBe(0);
    const json = root.toJSON() as { children: Array<{ nodeName: string; children?: unknown[] }> };
    expect(json.children).toHaveLength(1);
    expect(json.children[0]!.children).toHaveLength(1);
    const before = doc.version().toJSON();
    expect(purgeHollowEntries(doc, 'test-origin')).toBe(0);
    expect(doc.version().toJSON()).toEqual(before);
  });
});
