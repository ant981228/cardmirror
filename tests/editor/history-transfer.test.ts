/**
 * Packing an undo history as JSON and rebuilding it elsewhere
 * (history-plugin.ts, `serializeHistory` / `restoreHistory`): a document
 * that moves to another process keeps its undo and redo.
 *
 * The check is behavioural: after the move, the original and the copy
 * are driven through the same undos, redos and new edits, and must show
 * the same document and cursor at every step.
 */
import { describe, expect, it } from 'vitest';
import { EditorState, Selection, TextSelection, NodeSelection, AllSelection } from 'prosemirror-state';
import { undo, redo, undoDepth, redoDepth, closeHistory } from 'prosemirror-history';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { buildDocumentPlugins } from '../../src/editor/document-plugins.js';
import { serializeHistory, restoreHistory } from '../../src/editor/history-plugin.js';

const n = schema.nodes;
const card = (tag: string, body: string) =>
  n['card']!.createChecked(null, [
    n['tag']!.create({ id: newHeadingId() }, schema.text(tag)),
    n['card_body']!.create(null, schema.text(body)),
  ]);
const startDoc = () =>
  n['doc']!.createChecked(null, [
    card('Alpha', 'the first body of text here'),
    n['paragraph']!.create(null, schema.text('a loose paragraph between cards')),
    card('Beta', 'the second body of text here'),
  ]);

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/** Text positions in the document. */
function textPositions(state: EditorState): number[] {
  const out: number[] = [];
  state.doc.descendants((node, pos) => {
    if (node.isTextblock) for (let i = 0; i <= node.content.size; i++) out.push(pos + 1 + i);
    return true;
  });
  return out;
}

type Op = (s: EditorState) => EditorState;
function randomOp(r: () => number, allowHistory: boolean): Op {
  const k = r();
  const a = r(), b = r(), ch = String.fromCharCode(97 + Math.floor(r() * 26));
  if (allowHistory && k < 0.22) return (s) => { let o = s; undo(s, (tr) => (o = s.apply(tr))); return o; };
  if (allowHistory && k < 0.36) return (s) => { let o = s; redo(s, (tr) => (o = s.apply(tr))); return o; };
  if (k < 0.5) return (s) => s.apply(closeHistory(s.tr));
  if (k < 0.62) return (s) => { // delete a range inside one textblock
    const ps = textPositions(s); const from = ps[Math.floor(a * ps.length)]!;
    const $f = s.doc.resolve(from); const to = Math.min($f.end(), from + 1 + Math.floor(b * 5));
    return to > from ? s.apply(s.tr.delete(from, to)) : s;
  };
  if (k < 0.7) return (s) => { // a change that is NOT recorded (as a remote edit would be)
    const ps = textPositions(s); const at = ps[Math.floor(a * ps.length)]!;
    return s.apply(s.tr.insertText('~', at).setMeta('addToHistory', false));
  };
  if (k < 0.76) return (s) => { // duplicate a top-level block (the id guard appends a correction)
    const i = Math.floor(a * s.doc.childCount);
    return s.apply(s.tr.insert(s.doc.content.size, s.doc.child(i)));
  };
  if (k < 0.8) return (s) => { // node selection, then delete it
    const i = Math.floor(a * s.doc.childCount); let pos = 0;
    for (let j = 0; j < i; j++) pos += s.doc.child(j).nodeSize;
    if (s.doc.childCount < 2) return s;
    const sel = s.apply(s.tr.setSelection(NodeSelection.create(s.doc, pos)));
    return sel.apply(sel.tr.deleteSelection());
  };
  if (k < 0.83) return (s) => { const sel = s.apply(s.tr.setSelection(new AllSelection(s.doc))); return sel.apply(sel.tr.insertText(ch)); };
  return (s) => { // type at a cursor
    const ps = textPositions(s); const at = ps[Math.floor(a * ps.length)]!;
    const sel = s.apply(s.tr.setSelection(TextSelection.create(s.doc, at)));
    return sel.apply(sel.tr.insertText(ch));
  };
}

const same = (a: EditorState, b: EditorState, where: string): void => {
  // A duplicated heading gets a fresh RANDOM id on each side: compare
  // everything but the id values.
  const shape = (st: EditorState): string => JSON.stringify(st.doc.toJSON()).replace(/"id":"[^"]*"/g, '"id":"*"');
  if (shape(a) !== shape(b)) throw new Error(`documents differ ${where}\n${a.doc.toString().slice(0, 300)}\n${b.doc.toString().slice(0, 300)}`);
  expect(JSON.stringify(b.selection.toJSON()), `cursor ${where}`).toBe(JSON.stringify(a.selection.toJSON()));
  expect(undoDepth(b), `undo depth ${where}`).toBe(undoDepth(a));
  expect(redoDepth(b), `redo depth ${where}`).toBe(redoDepth(a));
};

describe('moving an undo history', () => {
  it('an empty history moves', () => {
    const a = EditorState.create({ doc: startDoc(), plugins: buildDocumentPlugins() });
    const json = JSON.parse(JSON.stringify(serializeHistory(a)));
    const b = restoreHistory(EditorState.create({ doc: a.doc, plugins: buildDocumentPlugins() }), json)!;
    expect(b).not.toBeNull();
    expect(undoDepth(b)).toBe(0);
  });

  it('refuses a format it does not know, and a state with no history', () => {
    const a = EditorState.create({ doc: startDoc(), plugins: buildDocumentPlugins() });
    expect(restoreHistory(a, { ...serializeHistory(a)!, v: 2 as never })).toBeNull();
    const bare = EditorState.create({ doc: startDoc() });
    expect(serializeHistory(bare)).toBeNull();
    expect(restoreHistory(bare, serializeHistory(a)!)).toBeNull();
  });

  it('undo, redo and new edits behave identically after the move', () => {
    const SEEDS = Number(process.env['CM_HISTORY_SEEDS'] ?? 150);
    let undosAfter = 0, redosAfter = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const r = rng(seed);
      let a = EditorState.create({ doc: startDoc(), plugins: buildDocumentPlugins() });
      const before = 5 + Math.floor(r() * 40);
      for (let i = 0; i < before; i++) a = randomOp(r, true)(a);
      // The move: JSON only, and a state built fresh from the document.
      const packed = JSON.parse(JSON.stringify({ doc: a.doc.toJSON(), sel: a.selection.toJSON(), hist: serializeHistory(a) }));
      let b = EditorState.create({ doc: schema.nodeFromJSON(packed.doc), plugins: buildDocumentPlugins() });
      b = b.apply(b.tr.setSelection(Selection.fromJSON(b.doc, packed.sel)).setMeta('addToHistory', false));
      const restored = restoreHistory(b, packed.hist);
      if (!restored) throw new Error(`seed ${seed}: history was not restored`);
      b = restored;
      // Make the original stand at the same cursor through the same kind of step.
      a = a.apply(a.tr.setSelection(a.selection).setMeta('addToHistory', false));
      same(a, b, `seed ${seed} right after the move`);
      undosAfter += undoDepth(a); redosAfter += redoDepth(a);
      // First drain some undo, then mix.
      for (let i = 0; i < 60; i++) {
        const op = i < 8 && r() < 0.7
          ? ((s: EditorState) => { let o = s; undo(s, (tr) => (o = s.apply(tr))); return o; })
          : randomOp(r, true);
        a = op(a); b = op(b);
        same(a, b, `seed ${seed} step ${i}`);
      }
      // And all the way down and back up.
      for (let i = 0; i < 200 && undoDepth(a) > 0; i++) { undo(a, (tr) => (a = a.apply(tr))); undo(b, (tr) => (b = b.apply(tr))); same(a, b, `seed ${seed} unwinding ${i}`); }
      for (let i = 0; i < 200 && redoDepth(a) > 0; i++) { redo(a, (tr) => (a = a.apply(tr))); redo(b, (tr) => (b = b.apply(tr))); same(a, b, `seed ${seed} rewinding ${i}`); }
    }
    console.log(`[history-transfer] ${SEEDS} histories moved; ${undosAfter} undo events and ${redosAfter} redo events carried`);
    expect(undosAfter).toBeGreaterThan(SEEDS);
    expect(redosAfter).toBeGreaterThan(0);
  });
});
