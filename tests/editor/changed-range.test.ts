/**
 * The single-pass range helpers against the definitions they replace.
 *
 * `changedRange` (both of them) and `replacedRange` used to take a
 * mapping slice per step, which costs the square of the number of
 * steps: Replace All with thousands of matches is one transaction with
 * a step per match. The single pass must give the same answer for any
 * transaction, so each is checked here against the slice-per-step
 * definition on random many-step transactions. `replacedRange` also
 * makes three promises find/replace relies on, checked the same way.
 */
import { describe, expect, it } from 'vitest';
import { EditorState, type Transaction } from 'prosemirror-state';
import { AddMarkStep, Mapping, RemoveMarkStep } from 'prosemirror-transform';
import { schema } from '../../src/schema/index.js';
import { changedRange, hasMirrors, replacedRange } from '../../src/editor/decoration-range.js';
import { changedRange as changedRangeOf } from '../../src/editor/transaction-utils.js';

/** A small fixed-seed generator, so a failure repeats. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function makeState(paras: number): EditorState {
  const words = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'that', 'the'];
  const nodes = [];
  for (let i = 0; i < paras; i++) {
    const text = Array.from({ length: 6 + (i % 5) }, (_, k) => words[(i * 3 + k) % words.length]).join(' ');
    nodes.push(schema.nodes['paragraph']!.create(null, schema.text(text)));
  }
  return EditorState.create({ doc: schema.nodes['doc']!.createChecked(null, nodes), schema });
}

/** A position inside some paragraph's text. */
function textPos(tr: Transaction, r: () => number): number {
  const doc = tr.doc;
  const child = Math.floor(r() * doc.childCount);
  let pos = 0;
  for (let i = 0; i < child; i++) pos += doc.child(i).nodeSize;
  const node = doc.child(child);
  return pos + 1 + Math.floor(r() * (node.content.size + 1));
}

/** A transaction of `steps` random edits: typing, deleting inside and
 *  across paragraphs, marks on and off, splits and joins. */
function randomTr(state: EditorState, steps: number, r: () => number): Transaction {
  const tr = state.tr;
  const underline = schema.marks['underline_mark']!.create();
  for (let i = 0; i < steps; i++) {
    const kind = r();
    try {
      if (kind < 0.3) {
        tr.insertText('xy'.slice(0, 1 + Math.floor(r() * 2)), textPos(tr, r));
      } else if (kind < 0.5) {
        const a = textPos(tr, r);
        const $a = tr.doc.resolve(a);
        const b = Math.min($a.end(), a + Math.floor(r() * 4));
        if (b > a) tr.delete(a, b);
      } else if (kind < 0.6) {
        const a = textPos(tr, r);
        const b = textPos(tr, r);
        if (a !== b) tr.delete(Math.min(a, b), Math.max(a, b));
      } else if (kind < 0.75) {
        const a = textPos(tr, r);
        const b = Math.min(tr.doc.resolve(a).end(), a + 1 + Math.floor(r() * 6));
        if (b > a) tr.addMark(a, b, underline);
      } else if (kind < 0.85) {
        const a = textPos(tr, r);
        const b = Math.min(tr.doc.resolve(a).end(), a + 1 + Math.floor(r() * 6));
        if (b > a) tr.removeMark(a, b, underline.type);
      } else if (kind < 0.93) {
        tr.split(textPos(tr, r));
      } else if (tr.doc.childCount > 2) {
        const child = 1 + Math.floor(r() * (tr.doc.childCount - 1));
        let pos = 0;
        for (let k = 0; k < child; k++) pos += tr.doc.child(k).nodeSize;
        tr.join(pos);
      }
    } catch {
      // A step that does not fit the document as it now stands is
      // skipped; the transaction keeps the steps that did.
    }
  }
  return tr;
}

function changedRangeBySlices(tr: Transaction): { from: number; to: number } | null {
  let from = Infinity;
  let to = -Infinity;
  tr.mapping.maps.forEach((map) => {
    map.forEach((_a, _b, nFrom, nTo) => {
      from = Math.min(from, nFrom);
      to = Math.max(to, nTo);
    });
  });
  tr.steps.forEach((step, i) => {
    const s = step as unknown as { from?: unknown; to?: unknown };
    if (typeof s.from !== 'number' || typeof s.to !== 'number') return;
    const after = tr.mapping.slice(i + 1);
    from = Math.min(from, after.map(s.from, -1));
    to = Math.max(to, after.map(s.to, 1));
  });
  return from > to ? null : { from, to };
}

function changedRangeOfBySlices(trs: readonly Transaction[]): { from: number; to: number } | null {
  let from = Infinity;
  let to = -Infinity;
  for (const tr of trs) {
    if (!tr.docChanged) continue;
    for (let i = 0; i < tr.steps.length; i++) {
      const step = tr.steps[i]!;
      const sub = tr.mapping.slice(i + 1);
      step.getMap().forEach((_a, _b, nFrom, nTo) => {
        from = Math.min(from, sub.map(nFrom, -1));
        to = Math.max(to, sub.map(nTo, 1));
      });
      if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
        from = Math.min(from, sub.map(step.from, -1));
        to = Math.max(to, sub.map(step.to, 1));
      }
    }
  }
  return from === Infinity ? null : { from, to };
}

/** The replaced stretch by its definition: each step's own range,
 *  taken back through the steps before it and forward through the
 *  steps after it. */
function replacedRangeBySlices(tr: Transaction): ReturnType<typeof replacedRange> {
  let oldFrom = Infinity;
  let oldTo = -Infinity;
  let newFrom = Infinity;
  let newTo = -Infinity;
  let hit = false;
  for (let i = 0; i < tr.mapping.maps.length; i++) {
    tr.mapping.maps[i]!.forEach((oStart, oEnd, nStart, nEnd) => {
      hit = true;
      // Built from the maps themselves: inverting a slice of a mapping
      // inverts all of it.
      const before = new Mapping(tr.mapping.maps.slice(0, i)).invert();
      const after = tr.mapping.slice(i + 1);
      oldFrom = Math.min(oldFrom, before.map(oStart, -1));
      oldTo = Math.max(oldTo, before.map(oEnd, 1));
      newFrom = Math.min(newFrom, after.map(nStart, -1));
      newTo = Math.max(newTo, after.map(nEnd, 1));
    });
  }
  return hit ? { oldFrom, oldTo, newFrom, newTo } : null;
}

describe('single-pass range helpers', () => {
  it('give the slice-per-step answers on random many-step transactions', () => {
    const r = rng(20261223);
    let withSteps = 0;
    for (let n = 0; n < 400; n++) {
      const state = makeState(3 + Math.floor(r() * 8));
      const tr = randomTr(state, 1 + Math.floor(r() * 14), r);
      if (tr.steps.length > 1) withSteps++;
      expect(changedRange(tr)).toEqual(changedRangeBySlices(tr));
      expect(changedRangeOf([tr])).toEqual(changedRangeOfBySlices([tr]));
      expect(replacedRange(tr)).toEqual(replacedRangeBySlices(tr));
    }
    // The comparison means something only if the transactions had
    // several steps each.
    expect(withSteps).toBeGreaterThan(300);
  });

  it('handle several transactions, and none', () => {
    const r = rng(7);
    const state = makeState(6);
    const a = randomTr(state, 5, r);
    const b = randomTr(state.apply(a), 5, r);
    expect(changedRangeOf([a, b])).toEqual(changedRangeOfBySlices([a, b]));
    expect(changedRangeOf([state.tr])).toBeNull();
    expect(changedRange(state.tr)).toBeNull();
    expect(replacedRange(state.tr)).toBeNull();
  });

  it('report no replaced range for a change of marks only', () => {
    const state = makeState(3);
    const tr = state.tr.addMark(2, 6, schema.marks['underline_mark']!.create());
    expect(replacedRange(tr)).toBeNull();
    expect(changedRange(tr)).toEqual({ from: 2, to: 6 });
  });

  it('step aside for a mapping with mirrored maps', () => {
    const state = makeState(4);
    const tr = state.tr.insertText('abc', 3).delete(3, 6).insertText('z', 10);
    expect(hasMirrors(tr.mapping)).toBe(false);
    (tr.mapping as unknown as { setMirror(a: number, b: number): void }).setMirror(0, 1);
    expect(hasMirrors(tr.mapping)).toBe(true);
    expect(changedRange(tr)).toEqual(changedRangeBySlices(tr));
    expect(changedRangeOf([tr])).toEqual(changedRangeOfBySlices([tr]));
    // The replaced stretch is given as the whole of both documents.
    expect(replacedRange(tr)).toEqual({ oldFrom: 0, oldTo: tr.before.content.size, newFrom: 0, newTo: tr.doc.content.size });
  });
});

describe('what replacedRange promises about positions', () => {
  it('before it nothing moved, after it everything moved alike, inside stays inside', () => {
    const r = rng(99);
    let checked = 0;
    for (let n = 0; n < 300; n++) {
      const state = makeState(3 + Math.floor(r() * 8));
      const tr = randomTr(state, 1 + Math.floor(r() * 12), r);
      const moved = replacedRange(tr);
      if (!moved) continue;
      const shift = tr.doc.content.size - tr.before.content.size;
      for (let p = 0; p <= tr.before.content.size; p++) {
        for (const assoc of [-1, 1] as const) {
          const got = tr.mapping.mapResult(p, assoc);
          if (p < moved.oldFrom) {
            expect(got.pos).toBe(p);
            expect(got.deleted).toBe(false);
          } else if (p > moved.oldTo) {
            expect(got.pos).toBe(p + shift);
            expect(got.deleted).toBe(false);
          } else {
            expect(got.pos).toBeGreaterThanOrEqual(moved.newFrom);
            expect(got.pos).toBeLessThanOrEqual(moved.newTo);
          }
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(10000);
  });
});
