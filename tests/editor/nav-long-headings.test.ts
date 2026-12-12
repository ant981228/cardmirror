// @vitest-environment jsdom

/**
 * Long headings in the nav pane (`navLongHeadings`). Pinned:
 *  - the default leaves the label a plain text node (end truncation, as
 *    before);
 *  - 'middle' splits a long label into a head and a tail of the last
 *    seven non-blank characters, leaves short labels alone, and re-renders on the
 *    setting change with no explicit call;
 *  - the label's text is the heading in every mode;
 *  - a find hit's mark survives the split, including across the seam;
 *  - only pocket, hat and block rows are affected: a tag stays plain;
 *  - untrusted values fall back to 'end'.
 */

import { describe, expect, it, afterEach } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { NavigationPanel, fillNavLabel, navLabelTailStart } from '../../src/editor/nav-panel.js';
import { settings } from '../../src/editor/settings.js';

const LONG = 'China will invade Taiwan by 2027 — Smith 26';

function setup(blocks: string[], tags: string[] = []) {
  const doc = schema.nodes['doc']!.create(null, [
    ...blocks.map((t) => schema.nodes['block']!.create({ id: newHeadingId() }, t ? schema.text(t) : undefined)),
    ...tags.map((t) =>
      schema.nodes['card']!.createChecked(null, [
        schema.nodes['tag']!.create({ id: newHeadingId() }, schema.text(t)),
        schema.nodes['card_body']!.create(null, schema.text('body')),
      ]),
    ),
  ]);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const view = new EditorView(container, { state: EditorState.create({ doc }) });
  const nav = new NavigationPanel(document.createElement('div'));
  nav.attach(view);
  nav.update(view.state.doc);
  const labels = (): HTMLElement[] => [
    ...((nav as unknown as Record<string, unknown>)['listEl'] as HTMLElement).querySelectorAll<HTMLElement>('.pmd-nav-label'),
  ];
  return { nav, labels };
}

afterEach(() => {
  settings.set('navLongHeadings', 'end');
  settings.set('navMaxLevel', 3);
});

describe('long headings in the nav pane', () => {
  it('leaves the label plain by default', () => {
    settings.set('navMaxLevel', 4);
    const { labels } = setup([LONG]);
    expect(labels()[0]!.children).toHaveLength(0);
    expect(labels()[0]!.textContent).toBe(LONG);
  });

  it('splits a long label for middle truncation when the setting changes', () => {
    settings.set('navMaxLevel', 4);
    const { labels } = setup([LONG, 'Short', ''], [LONG]);
    settings.set('navLongHeadings', 'middle');
    const [long, short, empty, tag] = labels();
    expect(long!.querySelector('.pmd-nav-label-head')!.textContent).toBe(LONG.slice(0, -8));
    expect(long!.querySelector('.pmd-nav-label-tail')!.textContent).toBe('Smith 26');
    expect(tag!.children).toHaveLength(0);
    expect(tag!.textContent).toBe(LONG);
    expect(long!.textContent).toBe(LONG);
    expect(short!.children).toHaveLength(0);
    expect(short!.textContent).toBe('Short');
    expect(empty!.childNodes).toHaveLength(0);
    settings.set('navLongHeadings', 'wrap');
    expect(labels()[0]!.children).toHaveLength(0);
    expect(labels()[0]!.textContent).toBe(LONG);
  });

  it('keeps a find hit marked on either side of the seam and across it', () => {
    const marks = (from: number, to: number): string[] => {
      const el = document.createElement('span');
      fillNavLabel(el, LONG, { from, to }, true);
      expect(el.textContent).toBe(LONG);
      return [...el.querySelectorAll('mark')].map(
        (m) => `${m.parentElement!.className.replace('pmd-nav-label-', '')}:${m.textContent}`,
      );
    };
    expect(marks(0, 5)).toEqual(['head:China']);
    expect(marks(LONG.length - 2, LONG.length)).toEqual(['tail:26']);
    expect(marks(LONG.length - 10, LONG.length - 5)).toEqual(['head:— ', 'tail:Smi']);
    const plain = document.createElement('span');
    fillNavLabel(plain, LONG, { from: 6, to: 10 }, false);
    expect(plain.querySelector('mark')!.textContent).toBe('will');
    expect(plain.querySelector('.pmd-nav-label-head')).toBeNull();
  });

  it('does not split a surrogate pair at the seam', () => {
    const el = document.createElement('span');
    fillNavLabel(el, 'A long heading 😀abcdef', null, true);
    expect(el.querySelector('.pmd-nav-label-tail')!.textContent).toBe('😀abcdef');
  });

  it('counts only non-blank characters toward the tail', () => {
    const tail = (t: string): string => t.slice(navLabelTailStart(t));
    expect(tail('Heading ends in a b c d e f g')).toBe('a b c d e f g');
    expect(tail('Trailing spaces go here   ')).toBe('s go here   ');
    expect(tail('Wide   gap 12345')).toBe('ap 12345');
    expect(navLabelTailStart('abcdefg')).toBe(0);
    expect(navLabelTailStart('a b c d e f g')).toBe(0);
    expect(navLabelTailStart('     ')).toBe(0);
    expect(navLabelTailStart('')).toBe(0);
  });

  it('falls back to the default for an unknown stored value', () => {
    settings.replaceAll({ ...settings.exportObject(), navLongHeadings: 'sideways' } as never);
    expect(settings.get('navLongHeadings')).toBe('end');
    settings.replaceAll({ ...settings.exportObject(), navLongHeadings: 'wrap' });
    expect(settings.get('navLongHeadings')).toBe('wrap');
  });
});
