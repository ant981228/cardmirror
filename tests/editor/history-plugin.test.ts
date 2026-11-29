/**
 * editorHistory (history-plugin.ts): prosemirror-history plus the
 * correction for transactions a plugin appends to an undo or redo.
 *
 * The field shape: a live view re-derives its content when its source
 * changes — including when an UNDO changes it. Without the correction
 * the next undo acted on stale positions.
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import { EditorState, Plugin, type Transaction } from 'prosemirror-state';
import { history, undo, redo } from 'prosemirror-history';
import type { Node as PMNode } from 'prosemirror-model';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { editorHistory } from '../../src/editor/history-plugin.js';
import { makeSelfRefPlugin } from '../../src/editor/self-transclusion-plugin.js';
import { createSelfRefNode } from '../../src/editor/self-transclusion.js';

afterEach(() => vi.restoreAllMocks());

const n = schema.nodes;

/** Source section, a live view of it, then a paragraph BELOW the view. */
function docWithView(): PMNode {
  const id = newHeadingId();
  return n['doc']!.createChecked(null, [
    n['block']!.create({ id }, schema.text('Source')),
    n['paragraph']!.create(null, schema.text('one')),
    n['block']!.create({ id: newHeadingId() }, schema.text('Other')),
    n['self_ref']!.create({ source_heading_id: id, source_label: 'Source' }, [
      n['paragraph']!.create(null, schema.text('one')),
    ]),
    n['paragraph']!.create(null, schema.text('abcdefgh')),
  ]);
}

class Ed {
  state: EditorState;
  constructor(doc: PMNode, hist: Plugin) {
    this.state = EditorState.create({ doc, plugins: [hist, makeSelfRefPlugin()] });
  }
  dispatch = (tr: Transaction): void => {
    this.state = this.state.apply(tr);
  };
  type(text: string, pos: number): void {
    this.dispatch(this.state.tr.insertText(text, pos));
  }
  undo(): void {
    undo(this.state, this.dispatch);
  }
  redo(): void {
    redo(this.state, this.dispatch);
  }
  get text(): string {
    return this.state.doc.textContent;
  }
}

/** Each edit its own undo step. */
function separateSteps(): void {
  let now = 1_700_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => (now += 5000));
}

const BELOW = 8 + 5 + 7 + 7 + 1 + 4; // inside "abcdefgh", after "abcd"
const IN_SOURCE = 10; // inside "one"

describe('editorHistory', () => {
  it('undo below a live view still hits the right text after undoing an edit to the view\'s source', () => {
    separateSteps();
    const ed = new Ed(docWithView(), editorHistory());
    const start = ed.state.doc;
    ed.type('X', BELOW);
    expect(ed.text).toContain('abcdXefgh');
    ed.type('q', IN_SOURCE);
    expect(ed.text).toBe('SourceoqneOtheroqneabcdXefgh'); // the view followed its source
    ed.undo();
    expect(ed.text).toBe('SourceoneOtheroneabcdXefgh');
    ed.undo();
    expect(ed.text).toBe('SourceoneOtheroneabcdefgh'); // X gone — not "e"
    expect(ed.state.doc.eq(start)).toBe(true);
    ed.redo();
    ed.redo();
    expect(ed.text).toBe('SourceoqneOtheroqneabcdXefgh');
    ed.undo();
    ed.undo();
    expect(ed.state.doc.eq(start)).toBe(true);
  });

  it('the plain library gets this wrong (the bug this plugin exists for)', () => {
    separateSteps();
    const ed = new Ed(docWithView(), history());
    ed.type('X', BELOW);
    ed.type('q', IN_SOURCE);
    ed.undo();
    ed.undo();
    // If this ever starts passing, the library fixed it upstream and
    // editorHistory's correction can be retired.
    expect(ed.text).not.toBe('SourceoneOtheroneabcdefgh');
  });

  it('undoing the insertion of a live view after undoing a source edit does not throw', () => {
    separateSteps();
    const id = newHeadingId();
    const doc = n['doc']!.createChecked(null, [
      n['block']!.create({ id }, schema.text('Source')),
      n['paragraph']!.create(null, schema.text('one')),
      n['paragraph']!.create(null, schema.text('two')),
    ]);
    const ed = new Ed(doc, editorHistory());
    ed.dispatch(ed.state.tr.insert(ed.state.doc.content.size, createSelfRefNode(schema, id, 'Source')));
    ed.type('q', IN_SOURCE);
    ed.undo();
    expect(() => ed.undo()).not.toThrow();
    expect(ed.state.doc.eq(doc)).toBe(true);
  });

  it('every short mix of edits, undo and redo unwinds to the start', () => {
    separateSteps();
    const acts: Record<string, (ed: Ed) => void> = {
      s: (ed) => ed.type('q', IN_SOURCE), // in the view's source
      b: (ed) => ed.type('X', ed.state.doc.content.size - 3), // below the view
      a: (ed) => ed.type('A', 3), // in the source heading, above everything
      u: (ed) => ed.undo(),
      r: (ed) => ed.redo(),
    };
    const keys = Object.keys(acts);
    const bad: string[] = [];
    const walk = (seq: string, depth: number): void => {
      if (seq.length === depth) {
        const ed = new Ed(docWithView(), editorHistory());
        const start = ed.state.doc;
        try {
          for (const k of seq) acts[k]!(ed);
          for (let i = 0; i < depth; i++) ed.undo();
          ed.state.doc.check();
          if (!ed.state.doc.eq(start)) bad.push(`${seq}: left "${ed.text}"`);
        } catch (err) {
          bad.push(`${seq}: threw ${(err as Error).message}`);
        }
        return;
      }
      for (const k of keys) walk(seq + k, depth);
    };
    for (let depth = 1; depth <= 5; depth++) walk('', depth);
    expect(bad, bad.slice(0, 10).join('\n')).toEqual([]);
  });

  it('is plain prosemirror-history when nothing is appended', () => {
    separateSteps();
    const doc = n['doc']!.createChecked(null, [n['paragraph']!.create(null, schema.text('hello'))]);
    const a = EditorState.create({ doc, plugins: [editorHistory()] });
    let state = a.apply(a.tr.insertText('!', 6));
    undo(state, (tr) => (state = state.apply(tr)));
    expect(state.doc.eq(doc)).toBe(true);
    redo(state, (tr) => (state = state.apply(tr)));
    expect(state.doc.textContent).toBe('hello!');
  });

  it('GUARD: the library internals the correction relies on are still there', () => {
    const plugin = history();
    const state = EditorState.create({
      doc: n['doc']!.createChecked(null, [n['paragraph']!.create(null, schema.text('x'))]),
      plugins: [plugin],
    });
    const hist = plugin.getState(state) as Record<string, unknown>;
    // If an upgrade breaks this, editorHistory silently falls back to
    // the plain (buggy) behavior — update history-plugin.ts.
    expect(typeof (hist['done'] as { addMaps?: unknown }).addMaps).toBe('function');
    expect(typeof (hist['undone'] as { addMaps?: unknown }).addMaps).toBe('function');
    expect(Object.keys(hist)).toEqual(['done', 'undone', 'prevRanges', 'prevTime', 'prevComposition']);
    expect((hist as object).constructor.length).toBe(5);
  });
});
