/**
 * The document's plugin list (document-plugins.ts) must work with NO
 * page: this file runs in vitest's default Node environment. It is what
 * a document host in a background process loads.
 */
import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { undo, redo } from 'prosemirror-history';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { buildDocumentPlugins } from '../../src/editor/document-plugins.js';
import { commentsKey, getCommentsState } from '../../src/editor/comments-plugin.js';
import { queueThreadAdds } from '../../src/editor/comment-clipboard.js';

const n = schema.nodes;
const card = (tag: string, body: string) =>
  n['card']!.createChecked(null, [
    n['tag']!.create({ id: newHeadingId() }, schema.text(tag)),
    n['card_body']!.create(null, schema.text(body)),
  ]);

describe('document plugins, with no page', () => {
  it('really has no DOM', () => {
    expect(typeof document).toBe('undefined');
    expect(typeof window).toBe('undefined');
  });

  it('builds, edits, corrects, and undoes', () => {
    let state = EditorState.create({
      doc: n['doc']!.createChecked(null, [card('One', 'first body'), card('Two', 'second body')]),
      plugins: buildDocumentPlugins(),
    });
    const start = state.doc;
    // Duplicate a card wholesale: the id guard must give the copy its own id.
    state = state.apply(state.tr.insert(state.doc.content.size, state.doc.child(0)));
    const ids: string[] = [];
    state.doc.descendants((node) => {
      if (node.type.name === 'tag') ids.push(node.attrs['id'] as string);
      return true;
    });
    expect(ids.length).toBe(3);
    expect(new Set(ids).size).toBe(3);
    state.doc.check();
    undo(state, (tr) => (state = state.apply(tr)));
    expect(state.doc.eq(start)).toBe(true);
    redo(state, (tr) => (state = state.apply(tr)));
    expect(state.doc.childCount).toBe(3);
  });

  it('derives a live view\'s content and refuses edits made through it', () => {
    const id = newHeadingId();
    let state = EditorState.create({
      doc: n['doc']!.createChecked(null, [
        n['block']!.create({ id }, schema.text('Source')),
        n['paragraph']!.create(null, schema.text('one')),
        n['self_ref']!.create({ source_heading_id: id, source_label: 'Source' }),
      ]),
      plugins: buildDocumentPlugins(),
    });
    state = state.apply(state.tr.insertText('q', 10)); // edit the source
    expect(state.doc.textContent).toBe('Sourceoqneoqne'); // the view was filled
    const before = state;
    state = state.apply(state.tr.insertText('!', state.doc.content.size - 3)); // inside the view
    expect(state).toBe(before);
  });

  it('adds a pasted comment\'s thread when the threads arrive with the paste from another process', () => {
    let state = EditorState.create({
      doc: n['doc']!.createChecked(null, [card('One', 'first body')]),
      plugins: buildDocumentPlugins(),
    });
    const thread = {
      id: 'pasted-1',
      comments: [{ id: 'pasted-1', author: 'T', initials: 'T', date: '2026-11-28T00:00:00Z', text: 'note', kind: 'human' as const, parentId: null }],
    };
    // The window that pasted sends the threads its clipboard carried…
    queueThreadAdds([thread]);
    // …and the paste itself: text carrying the comment's mark.
    const marked = schema.text('pasted', [schema.marks['comment_range']!.create({ threadId: 'pasted-1' })]);
    state = state.apply(state.tr.insert(8, marked).setMeta('paste', true).setMeta('uiEvent', 'paste'));
    expect([...getCommentsState(state).threads.keys()]).toEqual(['pasted-1']);
    expect(commentsKey.getState(state)).toBeDefined();
  });

  it('keeps tables consistent', () => {
    const cell = (t: string) => n['table_cell']!.createChecked(null, n['paragraph']!.create(null, schema.text(t)));
    let state = EditorState.create({
      doc: n['doc']!.createChecked(null, [
        n['table']!.createChecked(null, [
          n['table_row']!.createChecked(null, [cell('a'), cell('b')]),
          n['table_row']!.createChecked(null, [cell('c'), cell('d')]),
        ]),
      ]),
      plugins: buildDocumentPlugins(),
      selection: undefined,
    });
    // Remove one cell from the second row: the table is now ragged.
    const secondRowLastCell = state.doc.content.size - 1 - 1 - state.doc.child(0).child(1).child(1).nodeSize;
    state = state.apply(state.tr.delete(secondRowLastCell, secondRowLastCell + state.doc.child(0).child(1).child(1).nodeSize));
    const widths = [0, 1].map((r) => state.doc.child(0).child(r).childCount);
    expect(widths[0]).toBe(widths[1]); // the fixer evened it out
    void TextSelection;
  });
});
