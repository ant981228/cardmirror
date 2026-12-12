// @vitest-environment jsdom
/**
 * Undo of a MULTI-MOVE reorder in a session (Alphabetize, a section drag).
 *
 * Loro's UndoManager cannot undo a step holding two or more moves on a
 * MovableList: it loses items, or panics in movable_list_apply_delta.rs and
 * poisons the doc ("recursive use of an object" on every later call). Found
 * 2026-10-29: Alphabetize Selected Headings, then Ctrl+Z, killed the session.
 * The binding now commits one move per step and groups the steps
 * (cardmirrorMove in the loro-prosemirror patch); the undo guard keeps the
 * manager from merging them back. Pinned here, at the app's DEFAULT merge
 * interval, so the grouping, not a zero interval, is what holds them apart:
 *  - the Loro bug itself still exists (a canary for a future upgrade);
 *  - one undo restores an alphabetized order exactly, one redo re-sorts;
 *  - random permutations and section reorders undo in one keypress;
 *  - typing right after the reorder is its own step;
 *  - a partner's edit survives the undo, and peers converge.
 */
import { describe, it, expect } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { Fragment, Slice } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import { LoroUndoPlugin } from 'loro-prosemirror';
import { LoroDoc, LoroMap, UndoManager } from 'loro-crdt';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { alphabetizeSlots, type SectionSlot } from '../../src/editor/alphabetize-headings.js';
import {
  createUndoGuard,
  REORDER_TOO_OLD_MESSAGE,
  reorderTooLargeMessage,
  type UndoGuard,
} from '../../src/editor/collab/undo-guard.js';
import { SESSION_MAX_REORDER_MOVES, SESSION_UNDO_STEPS } from '../../src/editor/collab/collab-ui.js';
import { plannedReorderMoves } from '../../src/editor/collab/reorder-moves.js';
import { buildMoveTransaction } from '../../src/editor/drag-controller.js';
import { createLoroPeers, settle, docOf, cardNode, findText, type LoroPeer } from './_loro-helpers.js';

declare global {
  // eslint-disable-next-line no-var
  var __CM_MOVABLE_LIST__: boolean | undefined;
}

interface Rig {
  peers: LoroPeer[];
  guards: UndoGuard[];
}
async function rig(seed: PMNode, n = 1): Promise<Rig> {
  globalThis.__CM_MOVABLE_LIST__ = true;
  const guards: UndoGuard[] = [];
  const views: Array<EditorView | null> = [];
  const peers = await createLoroPeers(seed, n, (ldoc: LoroDoc) => {
    // As collab-ui builds it: the manager's default merge interval.
    const um = new UndoManager(ldoc, {});
    const idx = guards.length;
    const g = createUndoGuard({ doc: ldoc, undoManager: um, getView: () => views[idx] ?? null, onBlocked: () => {} });
    guards.push(g);
    return [LoroUndoPlugin({ doc: ldoc as never, undoManager: um }), g.plugin];
  });
  peers.forEach((p, i) => (views[i] = p.view));
  await settle();
  return { peers, guards };
}
/** A rig with its own limits: `maxMoves` is the guard's reorder ceiling,
 *  `maxSteps` the manager's stack size. Merging is off, so every edit is
 *  a step of its own. `said` collects what the guard told the user. */
async function limitedRig(
  seed: PMNode,
  n: number,
  limits: { maxMoves?: number; maxSteps?: number; ask?: boolean },
): Promise<Rig & { said: string[]; asked: Array<{ moves: number; max: number; proceed: () => boolean }> }> {
  globalThis.__CM_MOVABLE_LIST__ = true;
  const guards: UndoGuard[] = [];
  const said: string[] = [];
  const asked: Array<{ moves: number; max: number; proceed: () => boolean }> = [];
  const views: Array<EditorView | null> = [];
  const peers = await createLoroPeers(seed, n, (ldoc: LoroDoc) => {
    const um = new UndoManager(ldoc, {
      mergeInterval: 0,
      ...(limits.maxSteps !== undefined ? { maxUndoSteps: limits.maxSteps } : {}),
    });
    const idx = guards.length;
    const g = createUndoGuard({
      doc: ldoc,
      undoManager: um,
      getView: () => views[idx] ?? null,
      onBlocked: (m) => said.push(m),
      mergeInterval: 0,
      ...(limits.maxMoves !== undefined ? { maxGroupMoves: limits.maxMoves } : {}),
      ...(limits.ask ? { confirmLargeReorder: (moves, max, proceed) => asked.push({ moves, max, proceed }) } : {}),
    });
    guards.push(g);
    return [LoroUndoPlugin({ doc: ldoc as never, undoManager: um }), g.plugin];
  });
  peers.forEach((p, i) => (views[i] = p.view));
  await settle();
  return { peers, guards, said, asked };
}
/** Cards in REVERSE alphabetical order: sorting n of them takes exactly
 *  n - 1 moves (each step brings one card to its place from the end). */
const reversedDoc = (n: number): PMNode =>
  docOf(
    ...Array.from({ length: n }, (_, i) => `Card ${String(n - 1 - i).padStart(3, '0')}`).map((t) =>
      cardNode(t, [`${t} body`]),
    ),
  );
const sortedNames = (n: number): string[] => Array.from({ length: n }, (_, i) => `Card ${String(i).padStart(3, '0')}`);
const tick = (): Promise<void> => new Promise((res) => setTimeout(res, 5));

async function sync(peers: LoroPeer[]): Promise<void> {
  for (let r = 0; r < 3; r++) {
    const blobs = peers.map((p) => p.exportAll());
    peers.forEach((p) => blobs.forEach((b) => p.import(b)));
    await settle();
  }
}
async function press(r: Rig, i: number, key: 'undo' | 'redo'): Promise<boolean> {
  const v = r.peers[i]!.view;
  const ran = r.guards[i]![key](v.state, (tr) => v.dispatch(tr), v);
  await settle(6);
  return ran;
}

/** Top-level outline: block titles and card tags, in order. */
const outline = (d: PMNode): string[] => {
  const out: string[] = [];
  d.forEach((n) => out.push(n.type.name === 'block' ? `# ${n.textContent}` : n.firstChild!.textContent));
  return out;
};
const block = (text: string): PMNode => schema.nodes['block']!.create({ id: newHeadingId() }, schema.text(text));
/** The outline the binding has written to Loro — what a peer would see. */
const loroOutline = (ldoc: LoroDoc): string[] => {
  const seed = schema.nodeFromJSON(docJSON(ldoc));
  return outline(seed);
};
function docJSON(ldoc: LoroDoc): unknown {
  const conv = (m: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = { type: m['nodeName'] };
    const attrs = m['attributes'] as Record<string, unknown> | undefined;
    if (attrs && Object.keys(attrs).length) out['attrs'] = attrs;
    const kids = m['children'] as unknown[] | undefined;
    if (kids?.length) {
      out['content'] = kids.flatMap((k) =>
        typeof k === 'string' ? (k ? [{ type: 'text', text: k }] : []) : [conv(k as Record<string, unknown>)],
      );
    }
    return out;
  };
  return conv(ldoc.getMap('doc').toJSON() as Record<string, unknown>);
}

/** Every top-level child as one slot, keyed by its heading text. */
function topLevelSlots(d: PMNode): SectionSlot[] {
  const slots: SectionSlot[] = [];
  d.forEach((n, pos) => {
    const head = n.type.name === 'block' ? n : n.firstChild!;
    slots.push({ from: pos, to: pos + n.nodeSize, text: head.textContent });
  });
  return slots;
}
/** Sections: each block with the cards under it. */
function sectionSlots(d: PMNode): SectionSlot[] {
  const slots: SectionSlot[] = [];
  d.forEach((n, pos) => {
    if (n.type.name === 'block') slots.push({ from: pos, to: pos + n.nodeSize, text: n.textContent });
    else slots[slots.length - 1]!.to = pos + n.nodeSize;
  });
  return slots;
}
function alphabetize(v: EditorView, slots: SectionSlot[]): void {
  const tr = v.state.tr;
  expect(alphabetizeSlots(tr, slots)).toBe(true);
  v.dispatch(tr);
}

const TAGS = ['Kilo', 'Delta', 'Hotel', 'Alpha', 'Juliet', 'Echo', 'Charlie', 'India', 'Bravo', 'Foxtrot'];
const cardsDoc = (): PMNode => docOf(...TAGS.map((t) => cardNode(t, [`${t} body`])));

describe('undo of a multi-move reorder (one move per undo step)', () => {
  it('canary: Loro still cannot undo a step holding two moves', () => {
    // When a loro-crdt upgrade makes this pass, cardmirrorMove can go.
    const doc = new LoroDoc();
    const list = doc.getMovableList('l');
    for (let i = 0; i < 3; i++) list.insertContainer(i, new LoroMap()).set('v', i);
    doc.commit();
    const um = new UndoManager(doc, { mergeInterval: 0 });
    list.move(2, 0);
    list.move(2, 1);
    doc.commit();
    um.undo();
    expect(list.length, 'an item is lost').toBe(2);
  });

  it('Alphabetize, one undo restores the order, one redo re-sorts', async () => {
    const r = await rig(cardsDoc());
    const [A] = r.peers as [LoroPeer];
    const sorted = [...TAGS].sort();
    alphabetize(A.view, topLevelSlots(A.doc()));
    await settle();
    expect(outline(A.doc())).toEqual(sorted);
    expect(loroOutline(A.ldoc)).toEqual(sorted);

    expect(await press(r, 0, 'undo')).toBe(true);
    expect(outline(A.doc())).toEqual(TAGS);
    expect(loroOutline(A.ldoc)).toEqual(TAGS);
    expect(A.doc().textContent).toContain('Juliet body');

    expect(await press(r, 0, 'redo')).toBe(true);
    expect(outline(A.doc())).toEqual(sorted);
    expect(loroOutline(A.ldoc)).toEqual(sorted);
    A.destroy();
  });

  it('random permutations: each undone by one keypress, nothing lost', async () => {
    const r = await rig(cardsDoc());
    const [A] = r.peers as [LoroPeer];
    let seed = 20261029;
    const rnd = (): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let round = 0; round < 40; round++) {
      const before = A.doc();
      const kids: PMNode[] = [];
      before.forEach((n) => kids.push(n));
      for (let i = kids.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [kids[i], kids[j]] = [kids[j]!, kids[i]!];
      }
      A.view.dispatch(A.view.state.tr.replace(0, before.content.size, new Slice(Fragment.from(kids), 0, 0)));
      await settle();
      expect(await press(r, 0, 'undo')).toBe(true);
      expect(outline(A.doc()), `round ${round}`).toEqual(outline(before));
      expect(loroOutline(A.ldoc), `round ${round}`).toEqual(outline(before));
    }
    A.destroy();
    // 40 rounds against real Loro peers: ~2 s alone, but past the 5 s
    // default when the full suite saturates the workers.
  }, 30_000);

  it('sections (a block and its cards) reorder and undo as one', async () => {
    const seed = docOf(
      block('Zulu'),
      cardNode('Z one', ['z1']),
      cardNode('Z two', ['z2']),
      block('Mike'),
      cardNode('M one', ['m1']),
      block('Alpha'),
      cardNode('A one', ['a1']),
      cardNode('A two', ['a2']),
      cardNode('A three', ['a3']),
    );
    const r = await rig(seed);
    const [A] = r.peers as [LoroPeer];
    const original = outline(A.doc());
    alphabetize(A.view, sectionSlots(A.doc()));
    await settle();
    expect(outline(A.doc())).toEqual(['# Alpha', 'A one', 'A two', 'A three', '# Mike', 'M one', '# Zulu', 'Z one', 'Z two']);
    await press(r, 0, 'undo');
    expect(outline(A.doc())).toEqual(original);
    expect(loroOutline(A.ldoc)).toEqual(original);
    A.destroy();
  });

  it('typing right after the reorder is its own step', async () => {
    const r = await rig(cardsDoc());
    const [A] = r.peers as [LoroPeer];
    alphabetize(A.view, topLevelSlots(A.doc()));
    await settle();
    const at = findText(A.doc(), 'Echo body').to;
    A.view.dispatch(A.view.state.tr.insertText(' typed', at));
    await settle();
    await press(r, 0, 'undo');
    expect(A.doc().textContent).not.toContain('typed');
    expect(outline(A.doc()), 'the reorder still stands').toEqual([...TAGS].sort());
    await press(r, 0, 'undo');
    expect(outline(A.doc())).toEqual(TAGS);
    A.destroy();
  });

  it("a partner's edit survives the undo; peers converge", async () => {
    const r = await rig(cardsDoc(), 2);
    const [A, B] = r.peers as [LoroPeer, LoroPeer];
    alphabetize(A.view, topLevelSlots(A.doc()));
    await settle();
    await sync(r.peers);
    expect(outline(B.doc())).toEqual([...TAGS].sort());
    const at = findText(B.doc(), 'Hotel body').to;
    B.view.dispatch(B.view.state.tr.insertText(' «B»', at));
    await settle();
    await sync(r.peers);
    await press(r, 0, 'undo');
    await sync(r.peers);
    for (const p of r.peers) {
      expect(outline(p.doc())).toEqual(TAGS);
      expect(p.doc().textContent).toContain('Hotel body «B»');
    }
    expect(A.doc().eq(B.doc())).toBe(true);
    for (const p of r.peers) p.destroy();
  });

  it('a partner deleted one of the moved cards: the undo still returns and restores the rest', async () => {
    // Undoing the move of a card a partner has deleted leaves a hollow
    // slot in Loro's list, and with it there every later undo() answered
    // true, changed nothing and stayed on the stack: the group pop span
    // for ever (2026-12-03; the editor froze). The guard's step hook
    // removes the slot between the group's steps.
    let purged = 0;
    for (const gone of ['Hotel', 'Alpha', 'Kilo', 'Foxtrot']) {
      const r = await rig(cardsDoc(), 2);
      const [A, B] = r.peers as [LoroPeer, LoroPeer];
      alphabetize(A.view, topLevelSlots(A.doc()));
      await settle();
      await sync(r.peers);
      let range: { from: number; to: number } | null = null;
      B.doc().forEach((n, pos) => {
        if (n.firstChild!.textContent === gone) range = { from: pos, to: pos + n.nodeSize };
      });
      B.view.dispatch(B.view.state.tr.delete(range!.from, range!.to));
      await settle();
      await sync(r.peers);
      expect(await press(r, 0, 'undo'), `undo ran (${gone})`).toBe(true);
      await sync(r.peers);
      const want = TAGS.filter((t) => t !== gone);
      expect(outline(A.doc()), `order restored without ${gone}`).toEqual(want);
      expect(outline(B.doc())).toEqual(want);
      expect(A.doc().eq(B.doc())).toBe(true);
      expect(loroOutline(A.ldoc), 'nothing hollow left in Loro').toEqual(want);
      purged += r.guards[0]!.stats.hollowPurged;
      for (const p of r.peers) p.destroy();
    }
    // Not every deletion leaves a slot (a card the sort did not move has
    // no move to undo), but some of these do, and those were the freeze.
    expect(purged, 'at least one case exercised the hollow slot').toBeGreaterThan(0);
  });

  it('typing before the reorder is still undoable after that undo', async () => {
    const r = await rig(cardsDoc(), 2);
    const [A, B] = r.peers as [LoroPeer, LoroPeer];
    A.view.dispatch(A.view.state.tr.insertText(' early', findText(A.doc(), 'Echo body').to));
    await settle();
    await new Promise((res) => setTimeout(res, 1100)); // past the merge interval: its own step
    alphabetize(A.view, topLevelSlots(A.doc()));
    await settle();
    await sync(r.peers);
    let range: { from: number; to: number } | null = null;
    B.doc().forEach((n, pos) => {
      if (n.firstChild!.textContent === 'Hotel') range = { from: pos, to: pos + n.nodeSize };
    });
    B.view.dispatch(B.view.state.tr.delete(range!.from, range!.to));
    await settle();
    await sync(r.peers);
    await press(r, 0, 'undo');
    expect(outline(A.doc())).toEqual(TAGS.filter((t) => t !== 'Hotel'));
    expect(A.doc().textContent).toContain('Echo body early');
    await press(r, 0, 'undo');
    expect(A.doc().textContent, 'the earlier typing undoes next').not.toContain('early');
    for (const p of r.peers) p.destroy();
  });

  it('the shipped limits leave room: the stack is deeper than the largest undoable reorder', () => {
    expect(SESSION_MAX_REORDER_MOVES).toBe(300);
    expect(SESSION_UNDO_STEPS).toBeGreaterThan(SESSION_MAX_REORDER_MOVES);
  });

  it('a reorder at the limit undoes; one move over is applied, not recorded, and says so', async () => {
    // 8 reversed cards sort in exactly 7 moves.
    const at = await limitedRig(reversedDoc(8), 1, { maxMoves: 7 });
    const [A] = at.peers as [LoroPeer];
    const before = outline(A.doc());
    alphabetize(A.view, topLevelSlots(A.doc()));
    await settle();
    await tick();
    expect(at.said).toEqual([]);
    expect(await press(at, 0, 'undo')).toBe(true);
    expect(outline(A.doc())).toEqual(before);
    A.destroy();

    const over = await limitedRig(reversedDoc(8), 2, { maxMoves: 6 });
    const [C, D] = over.peers as [LoroPeer, LoroPeer];
    // An earlier edit, to show the history behind the reorder survives.
    C.view.dispatch(C.view.state.tr.insertText(' early', findText(C.doc(), 'Card 003 body').to));
    await settle();
    alphabetize(C.view, topLevelSlots(C.doc()));
    await settle();
    await tick();
    expect(outline(C.doc()), 'the reorder is applied').toEqual(sortedNames(8));
    expect(over.said).toEqual([reorderTooLargeMessage(7, 6)]);
    await sync(over.peers);
    expect(outline(D.doc()), 'and reaches the partner').toEqual(sortedNames(8));
    // Undo does not touch the reorder: it takes the edit before it.
    expect(await press(over, 0, 'undo')).toBe(true);
    expect(outline(C.doc()), 'still sorted').toEqual(sortedNames(8));
    expect(C.doc().textContent).not.toContain('early');
    expect(await press(over, 0, 'undo'), 'nothing further to undo').toBe(false);
    expect(outline(C.doc())).toEqual(sortedNames(8));
    await sync(over.peers);
    expect(C.doc().eq(D.doc())).toBe(true);
    expect(loroOutline(C.ldoc)).toEqual(sortedNames(8));
    for (const p of over.peers) p.destroy();
  });

  it('a reorder whose first steps have left the history is refused whole, not half undone', async () => {
    // 7 moves on a 10-step stack; 5 later edits push 2 of the moves out.
    const r = await limitedRig(reversedDoc(8), 2, { maxSteps: 10 });
    const [A, B] = r.peers as [LoroPeer, LoroPeer];
    alphabetize(A.view, topLevelSlots(A.doc()));
    await settle();
    for (let k = 0; k < 5; k++) {
      A.view.dispatch(A.view.state.tr.insertText(`${k}`, findText(A.doc(), 'Card 004 body').to));
      await settle();
    }
    expect(A.doc().textContent).toContain('Card 004 body43210');
    for (let k = 0; k < 5; k++) expect(await press(r, 0, 'undo')).toBe(true);
    expect(A.doc().textContent).toContain('Card 004 bodyCard');
    expect(outline(A.doc())).toEqual(sortedNames(8));
    // The reorder is next, and only 5 of its 7 steps are left.
    expect(await press(r, 0, 'undo'), 'refused').toBe(false);
    await tick();
    expect(outline(A.doc()), 'the order is exactly as it was').toEqual(sortedNames(8));
    expect(r.said).toEqual([REORDER_TOO_OLD_MESSAGE]);
    // Asking again is refused again, at once, with nothing moved.
    expect(await press(r, 0, 'undo')).toBe(false);
    expect(outline(A.doc())).toEqual(sortedNames(8));
    await sync(r.peers);
    expect(outline(B.doc())).toEqual(sortedNames(8));
    expect(A.doc().eq(B.doc())).toBe(true);
    expect(loroOutline(A.ldoc)).toEqual(sortedNames(8));
    // The edits undone before it can still be redone.
    expect(await press(r, 0, 'redo')).toBe(true);
    expect(A.doc().textContent).toContain('Card 004 body0');
    for (const p of r.peers) p.destroy();
  });

  it('the move count worked out beforehand is the count the binding makes', async () => {
    // With a ceiling of 1 the binding reports every multi-move reorder's
    // exact count, which is what the confirmation dialog must predict.
    let seed = 7;
    const rnd = (): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    let multi = 0;
    for (let round = 0; round < 14; round++) {
      const r = await limitedRig(cardsDoc(), 1, { maxMoves: 1 });
      const [A] = r.peers as [LoroPeer];
      const kids: PMNode[] = [];
      A.doc().forEach((n) => kids.push(n));
      for (let i = kids.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [kids[i], kids[j]] = [kids[j]!, kids[i]!];
      }
      const tr = A.view.state.tr.replaceWith(0, A.doc().content.size, kids);
      const predicted = plannedReorderMoves(A.doc(), tr.doc);
      A.view.dispatch(tr);
      await settle();
      await tick();
      if (predicted > 1) {
        multi++;
        expect(r.said, `round ${round}`).toEqual([reorderTooLargeMessage(predicted, 1)]);
      } else {
        expect(r.said, `round ${round}`).toEqual([]);
      }
      A.destroy();
    }
    expect(multi).toBeGreaterThan(8);
    // Not a pure reorder: left to the binding.
    const doc = cardsDoc();
    expect(plannedReorderMoves(doc, doc)).toBe(0);
    expect(plannedReorderMoves(doc, docOf(...TAGS.slice(1).map((t) => cardNode(t, ['x']))))).toBe(0);
  });

  it('an oversize reorder waits for the user: confirmed it applies quietly, declined it never happens', async () => {
    const r = await limitedRig(reversedDoc(8), 2, { maxMoves: 6, ask: true });
    const [A, B] = r.peers as [LoroPeer, LoroPeer];
    const before = outline(A.doc());
    alphabetize(A.view, topLevelSlots(A.doc()));
    await settle();
    await sync(r.peers);
    expect(outline(A.doc()), 'held back, not applied').toEqual(before);
    expect(outline(B.doc())).toEqual(before);
    expect(r.asked.map((a) => [a.moves, a.max])).toEqual([[7, 6]]);
    // Declined (the dialog is dismissed): nothing more happens, and
    // ordinary edits carry on.
    A.view.dispatch(A.view.state.tr.insertText(' typed', findText(A.doc(), 'Card 003 body').to));
    await settle();
    expect(A.doc().textContent).toContain('Card 003 body typed');
    expect(outline(A.doc())).toEqual(before);
    // The held edit no longer fits the document: it reports that.
    expect(r.asked[0]!.proceed(), 'stale after the edit').toBe(false);
    expect(outline(A.doc())).toEqual(before);

    // Asked again, and confirmed this time.
    alphabetize(A.view, topLevelSlots(A.doc()));
    await settle();
    expect(r.asked).toHaveLength(2);
    expect(r.asked[1]!.proceed()).toBe(true);
    expect(r.asked[1]!.proceed(), 'only once').toBe(false);
    await settle();
    await tick();
    expect(outline(A.doc())).toEqual(sortedNames(8));
    expect(r.said, 'no notice on top of the dialog').toEqual([]);
    await sync(r.peers);
    expect(outline(B.doc())).toEqual(sortedNames(8));
    // As promised, undo does not reverse it; it takes the typing instead.
    expect(await press(r, 0, 'undo')).toBe(true);
    expect(outline(A.doc())).toEqual(sortedNames(8));
    expect(A.doc().textContent).not.toContain('typed');
    await sync(r.peers);
    expect(A.doc().eq(B.doc())).toBe(true);
    for (const p of r.peers) p.destroy();
  });

  it('a reorder within the ceiling is never asked about', async () => {
    const r = await limitedRig(reversedDoc(8), 1, { maxMoves: 7, ask: true });
    const [A] = r.peers as [LoroPeer];
    alphabetize(A.view, topLevelSlots(A.doc()));
    await settle();
    expect(r.asked).toEqual([]);
    expect(outline(A.doc())).toEqual(sortedNames(8));
    A.destroy();
  });

  it('a drag is held and confirmed like Alphabetize: the real move transaction, one dispatch', async () => {
    // The drag controller dispatches ONE transaction (buildMoveTransaction)
    // and nothing after it depends on that edit having landed, so holding
    // it for the dialog is safe. Five cards dragged past fifteen is five
    // moves: the shorter side of the swap is what moves.
    const names = sortedNames(20);
    const r = await limitedRig(docOf(...names.map((t) => cardNode(t, [`${t} body`]))), 2, { maxMoves: 3, ask: true });
    const [A, B] = r.peers as [LoroPeer, LoroPeer];
    const kids: Array<{ from: number; to: number }> = [];
    A.doc().forEach((n, pos) => kids.push({ from: pos, to: pos + n.nodeSize }));
    const dragged = kids.slice(0, 5).map((k) => ({ from: k.from, to: k.to }));
    const tr = buildMoveTransaction(A.view.state, dragged as never, A.doc().content.size)!;
    expect(plannedReorderMoves(A.doc(), tr.doc)).toBe(5);
    A.view.dispatch(tr);
    await settle();
    expect(outline(A.doc()), 'held').toEqual(names);
    expect(r.asked.map((a) => [a.moves, a.max])).toEqual([[5, 3]]);
    expect(r.asked[0]!.proceed()).toBe(true);
    await settle();
    await tick();
    const want = [...names.slice(5), ...names.slice(0, 5)];
    expect(outline(A.doc())).toEqual(want);
    // The caret lands where the drag put it: the top of the dropped run.
    expect(A.view.state.selection.$from.node(1).firstChild!.textContent).toBe(names[0]);
    expect(r.said).toEqual([]);
    await sync(r.peers);
    expect(outline(B.doc())).toEqual(want);
    expect(A.doc().eq(B.doc())).toBe(true);

    // A short drag in the same session is not asked about and undoes.
    const kids2: Array<{ from: number; to: number }> = [];
    A.doc().forEach((n, pos) => kids2.push({ from: pos, to: pos + n.nodeSize }));
    const short = buildMoveTransaction(A.view.state, [kids2[19]!] as never, 0)!;
    A.view.dispatch(short);
    await settle();
    expect(r.asked).toHaveLength(1);
    expect(outline(A.doc())[0]).toBe(want[19]);
    expect(await press(r, 0, 'undo')).toBe(true);
    expect(outline(A.doc())).toEqual(want);
    for (const p of r.peers) p.destroy();
  });
});
