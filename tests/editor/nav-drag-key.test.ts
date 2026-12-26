// @vitest-environment jsdom
/**
 * The drag key (`navDragKey`): a modifier that stands in for the mouse
 * button when dragging headings in the navigation pane. Key down with
 * the pointer on a row is the press, moving the pointer is the drag,
 * key up is the release.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { type Node as PMNode } from 'prosemirror-model';
import { schema } from '../../src/schema/index.js';
import { NavigationPanel } from '../../src/editor/nav-panel.js';
import { dragController } from '../../src/editor/drag-controller.js';
import { collectHeadings } from '../../src/editor/headings.js';
import { settings, SETTINGS_DEFAULTS, SETTING_METADATA } from '../../src/editor/settings.js';

const block = (text: string, id: string): PMNode => schema.nodes['block']!.create({ id }, schema.text(text));
const card = (tag: string, id: string): PMNode =>
  schema.nodes['card']!.createChecked(null, [
    schema.nodes['tag']!.create({ id }, schema.text(tag)),
    schema.nodes['card_body']!.create(null, schema.text(`${tag} body`)),
  ]);

type Internals = {
  liEntries: Map<HTMLLIElement, { id: string | null }>;
  rowUnderPointer(): HTMLLIElement | null;
};

// jsdom has no hit testing; a drag in progress asks what is under the pointer.
beforeAll(() => {
  (document as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () => null;
});

const panels: NavigationPanel[] = [];
const views: EditorView[] = [];

/** Block A (a1), Block B (b1), Block C (c1), with the pointer resting
 *  on the row for `over` (null = on no row). */
function setup(over: string | null = 'A') {
  const doc = schema.nodes['doc']!.create(null, [
    block('Block A', 'A'),
    card('a1', 'a1'),
    block('Block B', 'B'),
    card('b1', 'b1'),
    block('Block C', 'C'),
    card('c1', 'c1'),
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
  const hover = { id: over };
  n.rowUnderPointer = () =>
    hover.id == null ? null : ([...n.liEntries].find(([, e]) => e.id === hover.id)?.[0] ?? null);
  return { view, nav, hover };
}

const key = (type: 'keydown' | 'keyup', k: string, mods: Partial<KeyboardEventInit> = {}): void => {
  const flag = { Shift: 'shiftKey', Control: 'ctrlKey', Alt: 'altKey', Meta: 'metaKey' }[k];
  // A modifier's own flag is set on its keydown and clear on its keyup.
  const own = flag && type === 'keydown' ? { [flag]: true } : {};
  document.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true, ...own, ...mods }));
};
const move = (x: number, y: number, mods: MouseEventInit = {}): void => {
  document.dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: y, bubbles: true, ...mods }));
};
const startOf = (doc: PMNode, id: string): number => {
  let found = -1;
  doc.forEach((node, offset) => {
    if (found < 0 && (node.attrs['id'] === id || node.firstChild?.attrs['id'] === id)) found = offset;
  });
  return found;
};
const order = (view: EditorView): string =>
  collectHeadings(view.state.doc, { skipCite: true })
    .map((e) => e.id)
    .join(' ');
const aim = (view: EditorView, insertPos: number): void => {
  (dragController as unknown as { hoverTarget: unknown }).hoverTarget = { view, insertPos };
};

afterEach(() => {
  if (dragController.isActive()) dragController.cancel();
  for (const p of panels.splice(0)) p.destroy();
  for (const v of views.splice(0)) v.destroy();
  settings.set('navDragKey', '');
  settings.set('dragInteractions', true);
  document.body.replaceChildren();
});

describe('navDragKey setting', () => {
  it('is none by default, sits with the other no-drag settings, and takes only the four modifiers', () => {
    expect(SETTINGS_DEFAULTS.navDragKey).toBe('');
    const meta = SETTING_METADATA.find((m) => m.key === 'navDragKey');
    expect(meta?.category).toBe('accessibility');
    expect(meta?.section).toBe('Selecting without dragging');
    for (const stored of ['a', 'F9', true, 'shift']) {
      localStorage.setItem('pmd-settings', JSON.stringify({ navDragKey: stored }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'pmd-settings', storageArea: localStorage }));
      expect(settings.get('navDragKey'), `stored ${String(stored)}`).toBe('');
    }
    localStorage.removeItem('pmd-settings');
  });
});

describe('dragging a heading with the drag key', () => {
  it('with no key set, a held modifier does nothing', () => {
    setup('A');
    key('keydown', 'Shift');
    move(100, 100);
    move(100, 160);
    expect(dragController.isActive()).toBe(false);
  });

  it('key down on a row, then moving past the threshold, drags that row with its section', () => {
    settings.set('navDragKey', 'Shift');
    const { view } = setup('A');
    key('keydown', 'Shift');
    expect(dragController.isActive(), 'a press is not yet a drag').toBe(false);
    move(100, 100);
    move(102, 102);
    expect(dragController.isActive(), 'under five pixels').toBe(false);
    move(100, 130);
    expect(dragController.isActive()).toBe(true);
    const items = dragController.getSession()!.items;
    expect(items.map((it) => it.id)).toEqual(['A']);
    expect(items[0]!.to).toBe(startOf(view.state.doc, 'B'));
  });

  it('letting go of the key drops it where the pointer is', () => {
    settings.set('navDragKey', 'Shift');
    const { view } = setup('A');
    key('keydown', 'Shift');
    move(100, 100);
    move(100, 140);
    aim(view, startOf(view.state.doc, 'C'));
    key('keyup', 'Shift');
    expect(dragController.isActive()).toBe(false);
    expect(order(view)).toBe('B b1 A a1 C c1');
  });

  it('the key let go without a drag does nothing: no jump, no selection', () => {
    settings.set('navDragKey', 'Shift');
    const { view } = setup('C');
    const before = view.state.selection.from;
    key('keydown', 'Shift');
    key('keyup', 'Shift');
    move(100, 100);
    move(100, 160);
    expect(dragController.isActive()).toBe(false);
    expect(view.state.selection.from).toBe(before);
    expect(document.querySelector('.pmd-nav-item-selected')).toBeNull();
  });

  it('the press must be on a row: moving onto one afterwards drags nothing', () => {
    settings.set('navDragKey', 'Shift');
    const { hover } = setup(null);
    key('keydown', 'Shift');
    hover.id = 'A';
    move(100, 100);
    move(100, 160);
    expect(dragController.isActive()).toBe(false);
  });

  it('another key before the drag begins calls it off (the modifier was a shortcut)', () => {
    settings.set('navDragKey', 'Meta');
    setup('A');
    key('keydown', 'Meta');
    key('keydown', 's', { metaKey: true });
    move(100, 100);
    move(100, 160);
    expect(dragController.isActive()).toBe(false);
  });

  it('the key pressed with another modifier already down is not a press', () => {
    settings.set('navDragKey', 'Shift');
    setup('A');
    key('keydown', 'Shift', { ctrlKey: true });
    move(100, 100);
    move(100, 160);
    expect(dragController.isActive()).toBe(false);
  });

  it('a real mouse press takes over from a key press that has not begun a drag', () => {
    settings.set('navDragKey', 'Shift');
    setup('A');
    key('keydown', 'Shift');
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    move(100, 100);
    move(100, 160);
    expect(dragController.isActive()).toBe(false);
  });

  it('Escape cancels the drag and nothing moves', () => {
    settings.set('navDragKey', 'Shift');
    const { view } = setup('A');
    const before = order(view);
    key('keydown', 'Shift');
    move(100, 100);
    move(100, 140);
    aim(view, startOf(view.state.doc, 'C'));
    key('keydown', 'Escape', { shiftKey: true });
    expect(dragController.isActive()).toBe(false);
    key('keyup', 'Shift');
    expect(order(view)).toBe(before);
  });

  it('the window losing focus cancels the drag', () => {
    settings.set('navDragKey', 'Shift');
    const { view } = setup('A');
    const before = order(view);
    key('keydown', 'Shift');
    move(100, 100);
    move(100, 140);
    aim(view, startOf(view.state.doc, 'C'));
    window.dispatchEvent(new Event('blur'));
    expect(dragController.isActive()).toBe(false);
    expect(order(view)).toBe(before);
  });

  it('does nothing while "Drag to rearrange" is off', () => {
    settings.set('navDragKey', 'Shift');
    settings.set('dragInteractions', false);
    setup('A');
    key('keydown', 'Shift');
    move(100, 100);
    move(100, 160);
    expect(dragController.isActive()).toBe(false);
  });

  it('a drag run by Alt is a move; Ctrl held with it makes it a copy', () => {
    settings.set('navDragKey', 'Alt');
    const { view } = setup('A');
    key('keydown', 'Alt');
    move(100, 100, { altKey: true });
    move(100, 140, { altKey: true });
    expect(dragController.isActive()).toBe(true);
    expect(dragController.isCopyMode()).toBe(false);
    move(100, 150, { altKey: true, ctrlKey: true });
    expect(dragController.isCopyMode()).toBe(true);
    move(100, 155, { altKey: true });
    aim(view, startOf(view.state.doc, 'C'));
    key('keyup', 'Alt');
    expect(order(view)).toBe('B b1 A a1 C c1');
  });

  it('a mouse drag still treats Alt as copy when Alt is not holding the drag', () => {
    settings.set('navDragKey', 'Shift');
    const { nav } = setup('A');
    const n = nav as unknown as Internals;
    const li = [...n.liEntries].find(([, e]) => e.id === 'A')![0];
    li.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: 100 }));
    move(100, 140, { altKey: true, buttons: 1 });
    expect(dragController.isActive()).toBe(true);
    expect(dragController.isCopyMode()).toBe(true);
  });

  it('a destroyed panel stops listening for the key', () => {
    settings.set('navDragKey', 'Shift');
    const { nav } = setup('A');
    nav.destroy();
    key('keydown', 'Shift');
    move(100, 100);
    move(100, 160);
    expect(dragController.isActive()).toBe(false);
  });
});
