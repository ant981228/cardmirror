// @vitest-environment jsdom
/**
 * The three "around the cursor" navigation pane commands: open, fold,
 * or put back to the pane's depth the headings above the caret, and
 * leave every other heading as it is.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { type Node as PMNode } from 'prosemirror-model';
import { schema } from '../../src/schema/index.js';
import { NavigationPanel } from '../../src/editor/nav-panel.js';

const heading = (type: 'pocket' | 'hat' | 'block', id: string): PMNode => schema.nodes[type]!.create({ id }, schema.text(id));
const card = (id: string): PMNode =>
  schema.nodes['card']!.createChecked(null, [
    schema.nodes['tag']!.create({ id }, schema.text(id)),
    schema.nodes['card_body']!.create(null, schema.text(`${id} body`)),
  ]);

type Internals = {
  liEntries: Map<HTMLLIElement, { id: string | null }>;
  collapsed: Set<string>;
};

const panels: NavigationPanel[] = [];
const views: EditorView[] = [];

/**
 * P1 > H1 > B1 > (c1, c2), then B2 > c3, then H2 > B3 > c4, then
 * P2 > c5. The pane starts at its default depth, Block: blocks folded,
 * pockets and hats open.
 */
function setup() {
  const doc = schema.nodes['doc']!.create(null, [
    heading('pocket', 'P1'),
    heading('hat', 'H1'),
    heading('block', 'B1'),
    card('c1'),
    card('c2'),
    heading('block', 'B2'),
    card('c3'),
    heading('hat', 'H2'),
    heading('block', 'B3'),
    card('c4'),
    heading('pocket', 'P2'),
    card('c5'),
  ]);
  const el = document.createElement('div');
  document.body.appendChild(el);
  const view = new EditorView(el, { state: EditorState.create({ doc }) });
  const nav = new NavigationPanel(document.createElement('div'));
  nav.attach(view);
  nav.update(view.state.doc);
  panels.push(nav);
  views.push(view);
  const n = nav as unknown as Internals;
  const rows = (): string => [...n.liEntries.values()].map((e) => e.id).join(' ');
  const folded = (): string => [...n.collapsed].sort().join(' ');
  /** Put the caret in the body of the card, or the text of the heading, with this id. */
  const caretIn = (id: string): void => {
    let at = -1;
    view.state.doc.descendants((node, pos) => {
      if (at >= 0) return false;
      if (node.attrs['id'] === id) at = node.type.name === 'tag' ? pos + node.nodeSize + 1 : pos + 1;
      return true;
    });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
  };
  return { view, nav, rows, folded, caretIn };
}

afterEach(() => {
  for (const p of panels.splice(0)) p.destroy();
  for (const v of views.splice(0)) v.destroy();
  document.body.replaceChildren();
});

describe('navigation pane: fold the path to the caret', () => {
  it('starts at the Block depth, with blocks folded', () => {
    const { rows, folded } = setup();
    expect(folded()).toBe('B1 B2 B3');
    expect(rows()).toBe('P1 H1 B1 B2 H2 B3 P2 c5');
  });

  it('expand opens only the headings above the caret', () => {
    const { nav, rows, folded, caretIn } = setup();
    caretIn('c2');
    nav.foldCaretPath('expand');
    expect(folded()).toBe('B2 B3');
    expect(rows()).toBe('P1 H1 B1 c1 c2 B2 H2 B3 P2 c5');
  });

  it('expand opens every level of a path folded higher up', () => {
    const { nav, rows, folded, caretIn } = setup();
    nav.setMaxLevel(1);
    expect(rows()).toBe('P1 P2');
    caretIn('c4');
    nav.foldCaretPath('expand');
    expect(rows()).toBe('P1 H1 H2 B3 c4 P2');
    // The other hat and the other pocket are still folded.
    expect(folded()).toBe('B1 B2 H1 P2');
  });

  it('collapse folds each heading above the caret and no other', () => {
    const { nav, rows, folded, caretIn } = setup();
    nav.setMaxLevel(4);
    expect(folded()).toBe('');
    caretIn('c3');
    nav.foldCaretPath('collapse');
    expect(folded()).toBe('B2 H1 P1');
    expect(rows()).toBe('P1 P2 c5');
  });

  it('collapse leaves the rest of the outline open when the top heading is reopened', () => {
    const { nav, rows, caretIn } = setup();
    nav.setMaxLevel(4);
    caretIn('c3');
    nav.foldCaretPath('collapse');
    caretIn('c4');
    nav.foldCaretPath('expand');
    // H1 and B2 were folded by the collapse; B1 never was.
    expect(rows()).toBe('P1 H1 H2 B3 c4 P2 c5');
  });

  it('reset puts the path back to the current depth', () => {
    const { nav, rows, folded, caretIn } = setup();
    caretIn('c1');
    nav.foldCaretPath('collapse');
    expect(rows()).toBe('P1 P2 c5');
    nav.foldCaretPath('reset');
    expect(folded()).toBe('B1 B2 B3');
    expect(rows()).toBe('P1 H1 B1 B2 H2 B3 P2 c5');
  });

  it('reset follows the depth the pane is set to, not the default', () => {
    const { nav, folded, caretIn } = setup();
    nav.setMaxLevel(2);
    expect(folded()).toBe('B1 B2 B3 H1 H2');
    caretIn('c1');
    nav.foldCaretPath('expand');
    expect(folded()).toBe('B2 B3 H2');
    // At depth 2 a hat is folded, so the path goes back to folded.
    nav.foldCaretPath('reset');
    expect(folded()).toBe('B1 B2 B3 H1 H2');
  });

  it('with the caret in a heading, that heading is part of the path', () => {
    const { nav, rows, caretIn } = setup();
    caretIn('B3');
    nav.foldCaretPath('expand');
    expect(rows()).toBe('P1 H1 B1 B2 H2 B3 c4 P2 c5');
    caretIn('H2');
    nav.foldCaretPath('collapse');
    expect(rows()).toBe('P1 P2 c5');
  });

  it('changes nothing when the path is already as asked', () => {
    const { nav, rows, folded, caretIn } = setup();
    const before = rows();
    const foldedBefore = folded();
    caretIn('c5');
    nav.foldCaretPath('expand');
    nav.foldCaretPath('reset');
    expect(rows()).toBe(before);
    expect(folded()).toBe(foldedBefore);
  });
});
