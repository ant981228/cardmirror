// @vitest-environment jsdom
/**
 * A Downfile comparison in progress (downfile-session.ts) and its
 * markers (downfile-plugin.ts): the list follows edits to your copy,
 * accepting and dismissing work, "accept all" never removes what only
 * you have, and both panes are marked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';
import { schema } from '../../src/schema/index.js';
import { extractItems } from '../../src/editor/downfile/downfile-diff.js';
import { BULK_KINDS, DownfileSession } from '../../src/editor/downfile/downfile-session.js';
import {
  downfileFromPlugin,
  downfileToPlugin,
  rebuildDownfileMarkers,
  setActiveDownfile,
} from '../../src/editor/downfile/downfile-plugin.js';

const n = schema.nodes;
const card = (tag: string, cite: string, body: string, id: string): PMNode =>
  n['card']!.createChecked(null, [
    n['tag']!.create({ id }, schema.text(tag)),
    n['cite_paragraph']!.create(null, schema.text(cite)),
    n['card_body']!.create(null, schema.text(body)),
  ]);
const block = (title: string, id: string): PMNode => n['block']!.create({ id }, schema.text(title));
const doc = (...nodes: PMNode[]): PMNode => n['doc']!.createChecked(null, nodes);

const canon = doc(
  block('Econ', 'b1'),
  card('One', 'A', 'the economy grew', 'c1'),
  card('Two', 'B', 'new in the canon', 'c2'),
  block('War', 'b2'),
  card('Three', 'C', 'peace holds', 'c3'),
  card('Four', 'D', 'also new', 'c4'),
);
const mineDoc = (): PMNode =>
  doc(
    block('Econ', 'b1'),
    card('One', 'A', 'the economy shrank', 'c1'),
    card('Mine', 'M', 'my own card', 'm1'),
    block('War', 'b2'),
    card('Three', 'C', 'peace holds', 'c3'),
  );

function scene() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  let view!: EditorView;
  const session = new DownfileSession(canon, () => view);
  setActiveDownfile({ session, reveal: () => {} });
  view = new EditorView(host, { state: EditorState.create({ doc: mineDoc(), plugins: [downfileToPlugin()] }) });
  const fromHost = document.createElement('div');
  document.body.appendChild(fromHost);
  const fromView = new EditorView(fromHost, {
    state: EditorState.create({ doc: canon, plugins: [downfileFromPlugin()] }),
    editable: () => false,
  });
  const redraw = (): void => {
    rebuildDownfileMarkers(view, 'to');
    rebuildDownfileMarkers(fromView, 'from');
  };
  session.subscribe(redraw);
  redraw();
  return { session, view, fromView, host, fromHost };
}
const titles = (d: PMNode): string[] => extractItems(d).map((it) => it.title);

afterEach(() => {
  setActiveDownfile(null);
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('a Downfile session', () => {
  it('lists the differences and counts them by kind', () => {
    const { session } = scene();
    expect(session.counts()).toEqual({ added: 2, removed: 1, changed: 1, format: 0, moved: 0 });
  });

  it('accepting one applies it and it leaves the list', () => {
    const { session, view } = scene();
    const added = session.visible().find((c) => c.kind === 'added' && c.label === 'Two')!;
    expect(session.accept(added)).toBe(true);
    expect(titles(view.state.doc)).toEqual(['Econ', 'One', 'Two', 'Mine', 'War', 'Three']);
    expect(session.counts().added).toBe(1);
  });

  it('dismissing hides a difference without changing your copy', () => {
    const { session, view } = scene();
    const before = view.state.doc;
    session.dismiss(session.visible().find((c) => c.kind === 'changed')!);
    expect(session.counts().changed).toBe(0);
    expect(view.state.doc).toBe(before);
  });

  it('accept all takes everything except what only you have', () => {
    const { session, view } = scene();
    expect(session.acceptAll(BULK_KINDS)).toBe(3);
    expect(titles(view.state.doc)).toEqual(['Econ', 'One', 'Two', 'Mine', 'War', 'Three', 'Four']);
    expect(session.counts()).toEqual({ added: 0, removed: 1, changed: 0, format: 0, moved: 0 });
    // Even when asked for by name, a bulk accept never removes your work.
    expect(session.acceptAll(['removed'])).toBe(0);
    expect(titles(view.state.doc)).toContain('Mine');
  });

  it('accept all can be limited to one section of the canon', () => {
    const { session, view } = scene();
    const war = session.current().from.find((it) => it.title === 'War')!;
    expect(session.acceptAll(BULK_KINDS, { from: war.pos, to: canon.content.size + 1 })).toBe(1);
    expect(titles(view.state.doc)).toEqual(['Econ', 'One', 'Mine', 'War', 'Three', 'Four']);
  });

  it('follows your own edits', () => {
    vi.useFakeTimers();
    const { session, view } = scene();
    // Type the canon's word over mine by hand.
    let at = -1;
    view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === 'the economy shrank') at = pos;
      return at < 0;
    });
    view.dispatch(view.state.tr.insertText('grew', at + 'the economy '.length, at + 'the economy shrank'.length));
    vi.advanceTimersByTime(500);
    expect(session.counts().changed).toBe(0);
  });

  it('formatting-only differences show only when asked for', () => {
    const { session } = scene();
    session.accept(session.visible().find((c) => c.kind === 'changed')!);
    expect(session.formattingShown()).toBe(false);
    session.setFormattingShown(true);
    expect(session.counts().format).toBe(0);
  });

  it('marks both panes, with a bar on each difference', () => {
    const { host, fromHost } = scene();
    expect(host.querySelectorAll('.pmd-df-changed')).toHaveLength(1);
    expect(host.querySelectorAll('.pmd-df-removed')).toHaveLength(1);
    expect(host.querySelector('.pmd-df-word-to')?.textContent).toBe('shrank');
    expect(fromHost.querySelector('.pmd-df-word-from')?.textContent).toBe('grew');
    expect(fromHost.querySelectorAll('.pmd-df-added')).toHaveLength(2);
    // Your copy: 2 insertion points, 1 changed, 1 only-yours. Canon: the 2 new runs.
    expect(host.querySelectorAll('.pmd-df-bar')).toHaveLength(4);
    expect(fromHost.querySelectorAll('.pmd-df-bar')).toHaveLength(2);
  });

  it('a bar’s button applies its change', () => {
    const { host, view } = scene();
    const bar = [...host.querySelectorAll<HTMLElement>('.pmd-df-bar-removed')][0]!;
    const remove = [...bar.querySelectorAll('button')].find((b) => b.textContent === 'Remove from my copy')!;
    remove.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(titles(view.state.doc)).not.toContain('Mine');
  });
});

describe('markers in the outlines', () => {
  it('colors a row by its own difference and counts what a section holds', async () => {
    const { navMarks, markNavList } = await import('../../src/editor/downfile/downfile-nav.js');
    const { session } = scene();
    const diff = session.current();
    const rowOf = (items: typeof diff.from, title: string): number => {
      const it = items.find((x) => x.title === title)!;
      return it.kind === 'card' ? it.pos + 1 : it.pos;
    };

    // The canon's outline: the two new cards are green, and each block
    // counts what is inside it.
    const from = navMarks(session, 'from');
    expect(from.get(rowOf(diff.from, 'Two'))?.own).toBe('added');
    expect(from.get(rowOf(diff.from, 'One'))?.own).toBe('changed');
    expect(from.get(rowOf(diff.from, 'Econ'))?.inside).toEqual({ changed: 1, added: 1 });
    expect(from.get(rowOf(diff.from, 'War'))?.inside).toEqual({ added: 1 });
    expect(from.get(rowOf(diff.from, 'Three'))).toBeUndefined();

    // Your outline: what you lack is counted where it would land.
    const to = navMarks(session, 'to');
    expect(to.get(rowOf(diff.to, 'Mine'))?.own).toBe('removed');
    expect(to.get(rowOf(diff.to, 'Econ'))?.inside).toEqual({ changed: 1, added: 1, removed: 1 });
    expect(to.get(rowOf(diff.to, 'War'))?.inside).toEqual({ added: 1 });

    // Rows as the outline draws them: marked, and marked again after a redraw.
    const list = document.createElement('ul');
    const row = (pos: number): HTMLLIElement => {
      const li = document.createElement('li');
      li.dataset['pos'] = String(pos);
      list.appendChild(li);
      return li;
    };
    const econ = row(rowOf(diff.to, 'Econ'));
    const mine = row(rowOf(diff.to, 'Mine'));
    document.body.appendChild(list);
    const marker = markNavList(list, session, 'to');
    marker.refresh();
    expect(mine.classList.contains('pmd-df-nav-removed')).toBe(true);
    expect(econ.querySelector('.pmd-df-nav-badge')?.textContent).toBe('3');
    expect(econ.querySelectorAll('.pmd-df-nav-dot')).toHaveLength(3);
    // The outline redraws its rows: the marks come back on their own.
    econ.querySelector('.pmd-df-nav-badge')!.remove();
    list.appendChild(document.createElement('li'));
    await new Promise((r) => setTimeout(r, 0));
    expect(econ.querySelector('.pmd-df-nav-badge')?.textContent).toBe('3');
    marker.destroy();
  });
});
