// @vitest-environment jsdom
/**
 * "Drop sections between any two headings" (`dragDropAnyLevel`). Off, a
 * dragged pocket / hat / block is offered a slot only in front of a
 * heading of its own level or shallower. On for a surface (the
 * navigation pane only, or the pane and the page), in front of any
 * heading or card there, except inside the section being dragged.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { type Node as PMNode } from 'prosemirror-model';
import { schema } from '../../src/schema/index.js';
import { NavigationPanel } from '../../src/editor/nav-panel.js';
import {
  buildMoveTransaction,
  dragController,
  dropSlotOffered,
  dropsAnyLevel,
  insideDraggedRange,
  type DragItem,
} from '../../src/editor/drag-controller.js';
import { collectHeadings } from '../../src/editor/headings.js';
import { settings, SETTINGS_DEFAULTS, SETTING_METADATA } from '../../src/editor/settings.js';

const block = (text: string, id: string): PMNode => schema.nodes['block']!.create({ id }, schema.text(text));
const card = (tag: string, id: string): PMNode =>
  schema.nodes['card']!.createChecked(null, [
    schema.nodes['tag']!.create({ id }, schema.text(tag)),
    schema.nodes['card_body']!.create(null, schema.text(`${tag} body`)),
  ]);

/** Block A (cards a1, a2), Block B (cards b1, b2, b3), with the
 *  outline showing tags. */
function setup() {
  settings.set('navMaxLevel', 4);
  const doc = schema.nodes['doc']!.create(null, [
    block('Block A', 'A'),
    card('a1', 'a1'),
    card('a2', 'a2'),
    block('Block B', 'B'),
    card('b1', 'b1'),
    card('b2', 'b2'),
    card('b3', 'b3'),
  ]);
  const el = document.createElement('div');
  document.body.appendChild(el);
  const view = new EditorView(el, { state: EditorState.create({ doc }) });
  const nav = new NavigationPanel(document.createElement('div'));
  nav.attach(view);
  nav.update(view.state.doc);
  return { view, nav };
}

/** Start of the top-level node holding the heading with this id. */
function startOf(doc: PMNode, id: string): number {
  let found = -1;
  doc.forEach((node, offset) => {
    if (found >= 0) return;
    if (node.attrs['id'] === id || node.firstChild?.attrs['id'] === id) found = offset;
  });
  return found;
}

/** The drag item for block `id` with everything under it. */
function sectionItem(doc: PMNode, id: string, nextId: string | null): DragItem {
  return {
    from: startOf(doc, id),
    to: nextId ? startOf(doc, nextId) : doc.content.size,
    id,
    type: 'block',
    level: 3,
    label: id,
  };
}

function slots(nav: NavigationPanel): number[] {
  const listEl = (nav as unknown as Record<string, unknown>)['listEl'] as HTMLElement;
  return [...listEl.querySelectorAll('.pmd-nav-drop-indicator')].map((el) =>
    parseInt((el as HTMLElement).dataset['insertPos'] ?? '-1', 10),
  );
}

afterEach(() => {
  if (dragController.isActive()) dragController.cancel();
  settings.set('dragDropAnyLevel', 'off');
  settings.set('navMaxLevel', SETTINGS_DEFAULTS.navMaxLevel);
  document.body.replaceChildren();
});

describe('dragDropAnyLevel setting', () => {
  it('is off by default, a three-way choice under General, and anything else stored reads as off', () => {
    expect(SETTINGS_DEFAULTS.dragDropAnyLevel).toBe('off');
    const meta = SETTING_METADATA.find((m) => m.key === 'dragDropAnyLevel');
    expect(meta?.kind).toBe('dragDropAnyLevel');
    expect(meta?.category).toBe('general');
    for (const stored of [true, 'yes', undefined, 3]) {
      localStorage.setItem('pmd-settings', JSON.stringify({ dragDropAnyLevel: stored }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'pmd-settings', storageArea: localStorage }));
      expect(settings.get('dragDropAnyLevel'), `stored ${String(stored)}`).toBe('off');
    }
    localStorage.removeItem('pmd-settings');
  });

  it('off: a slot only in front of the dragged level or shallower, on both surfaces', () => {
    for (const surface of ['nav', 'page'] as const) {
      expect(dropSlotOffered(3, 3, surface)).toBe(true);
      expect(dropSlotOffered(1, 3, surface)).toBe(true);
      expect(dropSlotOffered(4, 3, surface)).toBe(false);
      expect(dropSlotOffered(4, 4, surface)).toBe(true);
      expect(dropsAnyLevel(surface)).toBe(false);
    }
  });

  it('navigation pane: any heading there, the usual rule on the page', () => {
    settings.set('dragDropAnyLevel', 'nav');
    expect(dropSlotOffered(4, 3, 'nav')).toBe(true);
    expect(dropSlotOffered(4, 1, 'nav')).toBe(true);
    expect(dropSlotOffered(4, 3, 'page')).toBe(false);
    expect(dropSlotOffered(3, 3, 'page')).toBe(true);
    expect(dropsAnyLevel('nav')).toBe(true);
    expect(dropsAnyLevel('page')).toBe(false);
  });

  it('everywhere: any heading on both surfaces', () => {
    settings.set('dragDropAnyLevel', 'everywhere');
    for (const surface of ['nav', 'page'] as const) {
      expect(dropSlotOffered(4, 3, surface)).toBe(true);
      expect(dropSlotOffered(4, 1, surface)).toBe(true);
      expect(dropSlotOffered(2, 3, surface)).toBe(true);
    }
  });
});

describe('navigation pane slots for a dragged block', () => {
  it('off: only in front of the blocks and at the end', () => {
    const { view, nav } = setup();
    const doc = view.state.doc;
    dragController.begin({ view, items: [sectionItem(doc, 'A', 'B')] });
    expect(slots(nav).sort((x, y) => x - y)).toEqual(
      [startOf(doc, 'A'), startOf(doc, 'B'), doc.content.size].sort((x, y) => x - y),
    );
    view.destroy();
  });

  it.each(['nav', 'everywhere'] as const)('%s: also between the cards of another block, but not inside the dragged one', (where) => {
    settings.set('dragDropAnyLevel', where);
    const { view, nav } = setup();
    const doc = view.state.doc;
    dragController.begin({ view, items: [sectionItem(doc, 'A', 'B')] });
    const got = new Set(slots(nav));
    for (const id of ['B', 'b1', 'b2', 'b3']) expect(got, `slot before ${id}`).toContain(startOf(doc, id));
    expect(got).toContain(doc.content.size);
    // Its own cards: a block cannot be dropped into itself.
    for (const id of ['a1', 'a2']) expect(got, `no slot before ${id}`).not.toContain(startOf(doc, id));
    view.destroy();
  });

  it('turning the setting on changes nothing for a dragged card', () => {
    const { view, nav } = setup();
    const doc = view.state.doc;
    const item: DragItem = {
      from: startOf(doc, 'a1'),
      to: startOf(doc, 'a2'),
      id: 'a1',
      type: 'tag',
      level: 4,
      label: 'a1',
    };
    dragController.begin({ view, items: [item] });
    const off = slots(nav).slice().sort((x, y) => x - y);
    dragController.cancel();
    settings.set('dragDropAnyLevel', 'everywhere');
    dragController.begin({ view, items: [item] });
    expect(slots(nav).slice().sort((x, y) => x - y)).toEqual(off);
    view.destroy();
  });
});

describe('insideDraggedRange', () => {
  it('is true strictly inside a dragged range in the same view, false at its edges', () => {
    const { view } = setup();
    const doc = view.state.doc;
    const item = sectionItem(doc, 'A', 'B');
    dragController.begin({ view, items: [item] });
    const session = dragController.getSession();
    expect(insideDraggedRange(session, view, startOf(doc, 'a2'))).toBe(true);
    expect(insideDraggedRange(session, view, item.from)).toBe(false);
    expect(insideDraggedRange(session, view, item.to)).toBe(false);
    expect(insideDraggedRange(null, view, startOf(doc, 'a2'))).toBe(false);
    view.destroy();
  });
});

describe('a block dropped between two cards of another block', () => {
  it('lands there with its own cards, and the cards after it come under it', () => {
    const { view } = setup();
    const doc = view.state.doc;
    const tr = buildMoveTransaction(view.state, [sectionItem(doc, 'A', 'B')], startOf(doc, 'b2'));
    expect(tr).not.toBeNull();
    const after = tr!.doc;
    expect(() => after.check()).not.toThrow();
    const order = collectHeadings(after, { skipCite: true }).map((e) => e.id);
    expect(order).toEqual(['B', 'b1', 'A', 'a1', 'a2', 'b2', 'b3']);
    view.destroy();
  });

  it('a drop inside the dragged block itself is refused', () => {
    const { view } = setup();
    const doc = view.state.doc;
    expect(buildMoveTransaction(view.state, [sectionItem(doc, 'A', 'B')], startOf(doc, 'a2'))).toBeNull();
    view.destroy();
  });
});

describe('holding a drag over a collapsed row', () => {
  type Internals = {
    collapsed: Set<string>;
    listEl: HTMLElement;
    liEntries: Map<HTMLLIElement, { id: string | null; level: number; pos: number }>;
    maybeAutoExpand(entry: unknown): void;
    render(doc: PMNode): void;
  };
  /** Collapse block `id`, then hold the drag over its row for `ms`. */
  function holdOver(nav: NavigationPanel, view: EditorView, id: string, ms: number): Internals {
    const n = nav as unknown as Internals;
    n.collapsed.add(id);
    n.render(view.state.doc);
    const entry = [...n.liEntries.values()].find((e) => e.id === id);
    expect(entry, `row for ${id}`).toBeDefined();
    n.maybeAutoExpand(entry);
    vi.advanceTimersByTime(ms);
    return n;
  }
  const rowIds = (n: Internals): (string | null)[] => [...n.liEntries.values()].map((e) => e.id);

  afterEach(() => vi.useRealTimers());

  it('off: a block held over another collapsed block does not open it', () => {
    vi.useFakeTimers();
    const { view, nav } = setup();
    dragController.begin({ view, items: [sectionItem(view.state.doc, 'A', 'B')] });
    const n = holdOver(nav, view, 'B', 600);
    expect(n.collapsed.has('B')).toBe(true);
    view.destroy();
  });

  it('on: it opens after the hold, and its cards take drop slots', () => {
    vi.useFakeTimers();
    settings.set('dragDropAnyLevel', 'nav');
    const { view, nav } = setup();
    const doc = view.state.doc;
    dragController.begin({ view, items: [sectionItem(doc, 'A', 'B')] });
    const n = holdOver(nav, view, 'B', 200);
    expect(n.collapsed.has('B'), 'not before the hold is up').toBe(true);
    vi.advanceTimersByTime(300);
    expect(n.collapsed.has('B')).toBe(false);
    expect(rowIds(n)).toContain('b2');
    expect(slots(nav)).toContain(startOf(doc, 'b2'));
    view.destroy();
  });

  it('on: the dragged block itself never opens', () => {
    vi.useFakeTimers();
    settings.set('dragDropAnyLevel', 'nav');
    const { view, nav } = setup();
    dragController.begin({ view, items: [sectionItem(view.state.doc, 'A', 'B')] });
    const n = holdOver(nav, view, 'A', 600);
    expect(n.collapsed.has('A')).toBe(true);
    view.destroy();
  });

  it('a card held over a collapsed block opens it, with the setting off as before', () => {
    vi.useFakeTimers();
    const { view, nav } = setup();
    const doc = view.state.doc;
    dragController.begin({
      view,
      items: [{ from: startOf(doc, 'a1'), to: startOf(doc, 'a2'), id: 'a1', type: 'tag', level: 4, label: 'a1' }],
    });
    const n = holdOver(nav, view, 'B', 600);
    expect(n.collapsed.has('B')).toBe(false);
    view.destroy();
  });
});

describe('headings a drag opened, once the drag ends', () => {
  type Internals = {
    collapsed: Set<string>;
    autoExpanded: Set<string>;
    liEntries: Map<HTMLLIElement, { id: string | null; level: number; pos: number }>;
    maybeAutoExpand(entry: unknown): void;
    render(doc: PMNode): void;
  };
  const block3 = (): { view: EditorView; nav: NavigationPanel; n: Internals } => {
    settings.set('navMaxLevel', 4);
    const doc = schema.nodes['doc']!.create(null, [
      block('Block A', 'A'),
      card('a1', 'a1'),
      block('Block B', 'B'),
      card('b1', 'b1'),
      card('b2', 'b2'),
      block('Block C', 'C'),
      card('c1', 'c1'),
      card('c2', 'c2'),
    ]);
    const el = document.createElement('div');
    document.body.appendChild(el);
    const view = new EditorView(el, { state: EditorState.create({ doc }) });
    const nav = new NavigationPanel(document.createElement('div'));
    nav.attach(view);
    nav.update(view.state.doc);
    return { view, nav, n: nav as unknown as Internals };
  };
  /** Close blocks B and C, then hold the drag over each until it opens. */
  function openBoth(view: EditorView, n: Internals): void {
    n.collapsed.add('B');
    n.collapsed.add('C');
    n.render(view.state.doc);
    for (const id of ['B', 'C']) {
      n.maybeAutoExpand([...n.liEntries.values()].find((e) => e.id === id));
      vi.advanceTimersByTime(500);
    }
    expect([...n.autoExpanded].sort()).toEqual(['B', 'C']);
  }
  const dropAt = (view: EditorView, insertPos: number): boolean => {
    (dragController as unknown as { hoverTarget: unknown }).hoverTarget = { view, insertPos };
    return dragController.commit({});
  };

  afterEach(() => vi.useRealTimers());

  it('a drop among one heading\'s cards leaves that one open and closes the rest', () => {
    vi.useFakeTimers();
    settings.set('dragDropAnyLevel', 'nav');
    const { view, n } = block3();
    const doc = view.state.doc;
    dragController.begin({ view, items: [sectionItem(doc, 'A', 'B')] });
    openBoth(view, n);
    expect(dropAt(view, startOf(doc, 'c2'))).toBe(true);
    expect(n.collapsed.has('C'), 'dropped into C').toBe(false);
    expect(n.collapsed.has('B'), 'only passed over B').toBe(true);
    expect(n.autoExpanded.size).toBe(0);
    view.destroy();
  });

  it('a card dropped after a heading\'s last card went into it; a block dropped there did not', () => {
    vi.useFakeTimers();
    const { view, n } = block3();
    const doc = view.state.doc;
    const cardItem: DragItem = { from: startOf(doc, 'a1'), to: startOf(doc, 'B'), id: 'a1', type: 'tag', level: 4, label: 'a1' };
    dragController.begin({ view, items: [cardItem] });
    openBoth(view, n);
    // The boundary between B's last card and Block C.
    expect(dropAt(view, startOf(doc, 'C'))).toBe(true);
    expect(n.collapsed.has('B'), 'the card joined B').toBe(false);
    expect(n.collapsed.has('C')).toBe(true);
    view.destroy();

    const again = block3();
    const doc2 = again.view.state.doc;
    dragController.begin({ view: again.view, items: [sectionItem(doc2, 'A', 'B')] });
    again.n.collapsed.add('B');
    again.n.render(doc2);
    // Blocks only open under a dragged block when drops between any two headings are on.
    settings.set('dragDropAnyLevel', 'nav');
    again.n.maybeAutoExpand([...again.n.liEntries.values()].find((e) => e.id === 'B'));
    vi.advanceTimersByTime(500);
    expect(again.n.autoExpanded.has('B')).toBe(true);
    expect(dropAt(again.view, startOf(doc2, 'C'))).toBe(true);
    expect(again.n.collapsed.has('B'), 'the block landed beside B, not in it').toBe(true);
    again.view.destroy();
  });

  it('a cancelled drag closes everything it opened', () => {
    vi.useFakeTimers();
    settings.set('dragDropAnyLevel', 'nav');
    const { view, n } = block3();
    dragController.begin({ view, items: [sectionItem(view.state.doc, 'A', 'B')] });
    openBoth(view, n);
    dragController.cancel();
    expect(n.collapsed.has('B')).toBe(true);
    expect(n.collapsed.has('C')).toBe(true);
    expect(n.autoExpanded.size).toBe(0);
    view.destroy();
  });
});
