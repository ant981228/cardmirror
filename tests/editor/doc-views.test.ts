/**
 * LinkedViews (doc-views.ts): several editors on one document, with the
 * app's real document-level plugins. The broad random-editing evidence
 * for this design is the prototype rig
 * (doc-view-split-prototype.test.ts); these tests pin the shipped
 * engine itself.
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import { EditorState, Plugin, TextSelection, type Transaction } from 'prosemirror-state';
import { undo as plainUndo, redo as plainRedo } from 'prosemirror-history';
import type { Node as PMNode } from 'prosemirror-model';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { LinkedViews, docRedo, docUndo, docUndoDepth, isFromHost, type ViewPort } from '../../src/editor/doc-views.js';
import { readModePlugin, readModeAwareUndo, readModeAwareRedo, PMD_READ_MODE_TOGGLE } from '../../src/editor/read-mode-plugin.js';
import { readerViewPlugin, PMD_READER_VIEW_TOGGLE } from '../../src/editor/reader-view.js';
import { editorHistory } from '../../src/editor/history-plugin.js';
import { commentsPlugin, commentsKey, getCommentsState, type Thread } from '../../src/editor/comments-plugin.js';
import { commentGuardPlugin } from '../../src/editor/comment-guard.js';
import { claimRegion, coordinatorKey, editCoordinatorPlugin, leasedRanges } from '../../src/editor/ai/edit-coordinator.js';
import { makeSelfRefPlugin } from '../../src/editor/self-transclusion-plugin.js';
import { containerIntegrityPlugin } from '../../src/editor/container-integrity-plugin.js';
import { absorbPlugin } from '../../src/editor/absorb-plugin.js';
import { citeClassifierPlugin } from '../../src/editor/cite-classifier-plugin.js';
import { namedStyleNormalizerPlugin } from '../../src/editor/named-style-normalizer-plugin.js';
import { tableEditingPlugin } from '../../src/editor/table-plugins.js';
import { headingIdGuardPlugin } from '../../src/editor/heading-id-guard.js';

afterEach(() => vi.restoreAllMocks());

const n = schema.nodes;

/** The document-level plugins, in the app's order. `history: false` is
 *  a view's list. */
function plugins(history = true): Plugin[] {
  return [
    ...(history ? [editorHistory()] : []),
    readModePlugin,
    readerViewPlugin,
    commentsPlugin,
    commentGuardPlugin(),
    editCoordinatorPlugin,
    makeSelfRefPlugin(),
    containerIntegrityPlugin,
    absorbPlugin,
    citeClassifierPlugin,
    namedStyleNormalizerPlugin,
    tableEditingPlugin,
    headingIdGuardPlugin,
  ];
}

/** A stand-in for an editor window on the document. */
class View implements ViewPort {
  state: EditorState;
  received = 0;
  constructor(
    private readonly links: LinkedViews,
    state: EditorState,
  ) {
    this.state = state;
    links.attach(this);
  }
  /** The view's dispatch, as the shell wires it. */
  dispatch = (tr: Transaction): void => {
    if (this.links.concerns(tr)) {
      this.links.forward(this, tr);
      return;
    }
    this.state = this.state.apply(tr);
  };
  receive(tr: Transaction): void {
    this.received++;
    expect(isFromHost(tr)).toBe(true);
    this.state = this.state.apply(tr);
  }
  type(text: string, pos: number): void {
    this.dispatch(this.state.tr.insertText(text, pos));
  }
  get text(): string {
    return this.state.doc.textContent;
  }
  asView(): never {
    return { state: this.state, dispatch: this.dispatch, isDestroyed: false, get: () => this.state } as never;
  }
}

function card(tag: string, body: string): PMNode {
  return n['card']!.createChecked(null, [
    n['tag']!.create({ id: newHeadingId() }, schema.text(tag)),
    n['card_body']!.create(null, schema.text(body)),
  ]);
}
const twoCards = (): PMNode => n['doc']!.createChecked(null, [card('One', 'first body'), card('Two', 'second body')]);

function link(doc: PMNode, live?: EditorState): { links: LinkedViews; a: View; b: View; changes: boolean[] } {
  const changes: boolean[] = [];
  const start = live ?? EditorState.create({ doc, plugins: plugins() });
  const links = new LinkedViews(start, {
    hostPlugins: () => plugins(),
    documentMetas: [commentsKey, coordinatorKey],
    onHostChange: (docChanged) => changes.push(docChanged),
  });
  const a: View = new View(links, links.viewState(plugins(false), () => a, start));
  const b: View = new View(links, links.viewState(plugins(false), () => b));
  return { links, a, b, changes };
}
const same = (r: { links: LinkedViews; a: View; b: View }): void => {
  expect(r.a.state.doc.eq(r.links.state.doc)).toBe(true);
  expect(r.b.state.doc.eq(r.links.state.doc)).toBe(true);
};
/** Each edit its own undo step. */
function separateSteps(): void {
  let now = 1_700_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => (now += 5000));
}

describe('LinkedViews', () => {
  it('typing in one view appears in the host and the other view; the typing view keeps its cursor', () => {
    const r = link(twoCards());
    r.a.dispatch(r.a.state.tr.setSelection(TextSelection.create(r.a.state.doc, 5)));
    r.b.dispatch(r.b.state.tr.setSelection(TextSelection.create(r.b.state.doc, 30)));
    r.a.dispatch(r.a.state.tr.insertText('!', 5));
    same(r);
    expect(r.links.state.doc.textContent).toBe('One!first bodyTwosecond body');
    expect(r.a.state.selection.from).toBe(6); // after what it typed
    expect(r.b.state.selection.from).toBe(31); // carried along, not moved to the edit
    expect(r.changes).toEqual([true]);
  });

  it('a view never changes its own document: a change the host refuses changes nothing', () => {
    const id = newHeadingId();
    const doc = n['doc']!.createChecked(null, [
      n['block']!.create({ id }, schema.text('Source')),
      n['paragraph']!.create(null, schema.text('one')),
      n['self_ref']!.create({ source_heading_id: id, source_label: 'Source' }, [
        n['paragraph']!.create(null, schema.text('one')),
      ]),
    ]);
    const r = link(doc);
    const before = r.links.state.doc;
    // Typing INSIDE the live view (position within its mirrored paragraph).
    r.a.type('x', 16);
    expect(r.links.state.doc.eq(before)).toBe(true);
    same(r);
    // Typing in the source: the host re-derives the live view, and that
    // derived change reaches both views past their own live-view filter.
    r.b.type('q', 10);
    expect(r.links.state.doc.textContent).toBe('Sourceoqneoqne');
    same(r);
  });

  it('the host\'s own corrections reach the views (heading ids stay unique)', () => {
    const r = link(twoCards());
    // Duplicate the first card wholesale: the id guard must re-id the copy.
    const first = r.a.state.doc.child(0);
    r.a.dispatch(r.a.state.tr.insert(r.a.state.doc.content.size, first));
    same(r);
    const ids: string[] = [];
    r.links.state.doc.descendants((node) => {
      if (node.type.name === 'tag') ids.push(node.attrs['id'] as string);
      return true;
    });
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(3);
  });

  it('undo from one view reverts what the other typed; redo brings it back; depths are the host\'s', () => {
    separateSteps();
    const r = link(twoCards());
    const start = r.links.state.doc;
    r.a.type('A', 5);
    r.b.type('B', 20);
    expect(r.links.undoDepth).toBe(2);
    expect(r.links.undo(r.b)).toBe(true); // B's own
    expect(r.links.undo(r.b)).toBe(true); // A's, undone from B
    expect(r.links.state.doc.eq(start)).toBe(true);
    same(r);
    expect(r.links.undo(r.a)).toBe(false);
    expect(r.links.redoDepth).toBe(2);
    r.links.redo(r.a);
    r.links.redo(r.a);
    expect(r.links.state.doc.textContent).toContain('One!'.replace('!', 'A'));
    same(r);
  });

  it('comment threads are the document\'s: adding, resolving and deleting reach every view', () => {
    const r = link(twoCards());
    const thread: Thread = {
      id: 'c1',
      comments: [{ id: 'c1', author: 'T', initials: 'T', date: '2026-11-28T00:00:00Z', text: 'note', kind: 'human', parentId: null }],
    };
    r.a.dispatch(
      r.a.state.tr
        .addMark(7, 12, schema.marks['comment_range']!.create({ threadId: 'c1' }))
        .setMeta(commentsKey, { type: 'add', thread }),
    );
    same(r);
    for (const s of [r.links.state, r.a.state, r.b.state]) expect([...getCommentsState(s).threads.keys()]).toEqual(['c1']);
    // Resolving changes no content — still forwarded.
    r.b.dispatch(r.b.state.tr.setMeta(commentsKey, { type: 'set-resolved', threadId: 'c1', resolved: true }));
    for (const s of [r.links.state, r.a.state, r.b.state]) {
      expect(getCommentsState(s).threads.get('c1')!.comments[0]!.resolved).toBe(true);
    }
    r.a.dispatch(r.a.state.tr.setMeta(commentsKey, { type: 'delete-thread', threadId: 'c1' }));
    for (const s of [r.links.state, r.a.state, r.b.state]) expect(getCommentsState(s).threads.size).toBe(0);
  });

  it('an AI edit lock claimed in one view blocks typing from the other, lets its own write through, and releases everywhere', () => {
    const r = link(twoCards());
    // View A's operation claims "first" in the first body (positions 7–12).
    const lease = claimRegion(r.a.asView(), { from: 7, to: 12 }, { label: 'test' })!;
    expect(lease).not.toBeNull();
    for (const s of [r.links.state, r.a.state, r.b.state]) expect(leasedRanges(s)).toEqual([{ from: 7, to: 12 }]);
    // The other view cannot type inside it.
    const before = r.links.state.doc;
    r.b.type('x', 9);
    expect(r.links.state.doc.eq(before)).toBe(true);
    // Typing before it moves the lock in every copy alike.
    r.b.type('zz', 2);
    for (const s of [r.links.state, r.a.state, r.b.state]) expect(leasedRanges(s)).toEqual([{ from: 9, to: 14 }]);
    // The operation's own write goes through the lock and does not drop it in the views.
    lease.apply(r.a.state.tr.insertText('FIRST', 9, 14));
    expect(r.links.state.doc.textContent).toContain('FIRST body');
    same(r);
    expect(leasedRanges(r.b.state)).toEqual(leasedRanges(r.links.state));
    expect(leasedRanges(r.a.state)).toEqual(leasedRanges(r.links.state));
    lease.release();
    for (const s of [r.links.state, r.a.state, r.b.state]) expect(leasedRanges(s)).toEqual([]);
  });

  it('takes over a live editor with its undo history, and hands it back when one view is left', () => {
    separateSteps();
    // One ordinary editor, with an edit in its history.
    let single = EditorState.create({ doc: twoCards(), plugins: plugins() });
    const start = single.doc;
    single = single.apply(single.tr.insertText('!', 5));
    // A second view is opened.
    const r = link(start, single);
    expect(r.links.undoDepth).toBe(1);
    r.b.type('?', 20);
    // …and closed again: the document is one ordinary editor once more.
    r.links.detach(r.b);
    let back = r.links.release(plugins(), r.a.state.selection);
    expect(back.doc.textContent).toContain('One!');
    expect(back.doc.textContent).toContain('?');
    // Its own undo reaches back through both edits.
    plainUndo(back, (tr) => (back = back.apply(tr)));
    plainUndo(back, (tr) => (back = back.apply(tr)));
    expect(back.doc.eq(start)).toBe(true);
    plainRedo(back, (tr) => (back = back.apply(tr)));
    plainRedo(back, (tr) => (back = back.apply(tr)));
    expect(back.doc.textContent).toContain('One!');
  });

  it('a third view joining late starts from the current document and follows it', () => {
    const r = link(twoCards());
    r.a.type('A', 5);
    const c: View = new View(r.links, r.links.viewState(plugins(false), () => c));
    expect(c.state.doc.eq(r.links.state.doc)).toBe(true);
    r.b.type('B', 20);
    expect(c.state.doc.eq(r.links.state.doc)).toBe(true);
    c.type('C', 3);
    same(r);
    expect(c.state.doc.eq(r.links.state.doc)).toBe(true);
    expect(r.links.viewCount).toBe(3);
  });

  it('a change by the document itself (no view) reaches the views', () => {
    const r = link(twoCards());
    r.links.dispatchHost(r.links.state.tr.insertText('host', 5));
    same(r);
    expect(r.a.text).toContain('Onehost');
  });

  it('a change a view asks for while being updated runs afterwards, so every view sees changes in order', () => {
    const r = link(twoCards());
    // View B answers the first update it receives with an edit of its own.
    let answered = false;
    const original = r.b.receive.bind(r.b);
    r.b.receive = (tr) => {
      original(tr);
      if (!answered && tr.docChanged) {
        answered = true;
        r.b.type('B', 3);
      }
    };
    r.a.type('A', 5);
    same(r);
    expect(r.links.state.doc.textContent).toContain('A');
    expect(r.links.state.doc.textContent).toContain('B');
  });

  it('two views answering each other forever are cut off instead of hanging the window', () => {
    const r = link(twoCards());
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let echoes = 0;
    for (const v of [r.a, r.b]) {
      const original = v.receive.bind(v);
      v.receive = (tr) => {
        original(tr);
        if (tr.docChanged && echoes < 100_000) {
          echoes++;
          v.type('x', 3); // every update is answered with another edit
        }
      };
    }
    r.a.type('A', 5);
    // It stopped by itself, well short of the cap this test would allow.
    expect(echoes).toBeLessThan(2000);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0]![0])).toContain('linked views');
    same(r);
  });

  it('undo commands work from a view\'s state: they reach the document\'s history', () => {
    separateSteps();
    const r = link(twoCards());
    r.a.type('A', 5);
    expect(docUndoDepth(r.b.state)).toBe(1); // the view itself holds no history
    expect(docUndo(r.b.state, r.b.dispatch)).toBe(true);
    expect(r.links.state.doc.textContent).not.toContain('A');
    same(r);
    expect(docUndo(r.b.state, r.b.dispatch)).toBe(false);
    expect(docRedo(r.a.state, r.a.dispatch)).toBe(true);
    expect(r.links.state.doc.textContent).toContain('A');
  });

  it('a view in read mode stays read-only: its own rules are asked before an edit is forwarded', () => {
    separateSteps();
    const r = link(twoCards());
    r.a.type('A', 5); // before read mode
    // View B goes into read mode (a view-level switch: not forwarded).
    r.b.dispatch(r.b.state.tr.setMeta(PMD_READ_MODE_TOGGLE, true));
    expect(readModePlugin.getState(r.b.state)?.on).toBe(true);
    expect(readModePlugin.getState(r.a.state)?.on).toBe(false);
    const before = r.links.state.doc;
    r.b.type('x', 9); // typing in the read-mode view
    expect(r.links.state.doc.eq(before)).toBe(true);
    // …while the other view still edits, and the read-mode view follows.
    r.a.type('B', 20);
    same(r);
    // Undo and Redo do nothing from the read-mode view…
    const mid = r.links.state.doc;
    expect(readModeAwareUndo(r.b.state, r.b.dispatch)).toBe(true);
    expect(r.links.state.doc.eq(mid)).toBe(true);
    expect(readModeAwareRedo(r.b.state, r.b.dispatch)).toBe(true);
    expect(r.links.state.doc.eq(mid)).toBe(true);
    // …and the same in the reading view.
    r.b.dispatch(r.b.state.tr.setMeta(PMD_READ_MODE_TOGGLE, false));
    r.b.dispatch(r.b.state.tr.setMeta(PMD_READER_VIEW_TOGGLE, true));
    expect(readModeAwareUndo(r.b.state, r.b.dispatch)).toBe(true);
    expect(r.links.state.doc.eq(mid)).toBe(true);
    // The ordinary view undoes as usual: first its own edit…
    expect(readModeAwareUndo(r.a.state, r.a.dispatch)).toBe(true);
    expect(r.links.state.doc.textContent).not.toContain('B');
    expect(r.links.state.doc.textContent).toContain('A');
    // …then the one from before the other view went into read mode.
    expect(readModeAwareUndo(r.a.state, r.a.dispatch)).toBe(true);
    expect(r.links.state.doc.textContent).not.toContain('A');
  });
});
