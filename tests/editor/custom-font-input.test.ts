// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

const store = vi.hoisted(() => ({ bodyFont: 'Times New Roman' } as Record<string, string>));
vi.mock('../../src/editor/settings.js', () => ({
  settings: { get: (k: string) => store[k], set: (k: string, v: string) => (store[k] = v), subscribe: () => () => {} },
}));
vi.mock('../../src/editor/font-detect.js', () => ({ isFontAvailable: (f: string) => f === 'Real Font' }));

import {
  attachCustomFontInput,
  matchFontFamilies,
  resetLocalFontCacheForTests,
} from '../../src/editor/custom-font-input.js';

function pick(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event('change'));
}

describe('custom font input', () => {
  it('saves any typed font name and warns when it is not installed', () => {
    const wrap = document.createElement('div');
    const select = document.createElement('select');
    for (const v of ['Arial', '__pmd_other_font__']) select.append(new Option(v, v));
    attachCustomFontInput(wrap, select, 'bodyFont');
    const input = wrap.querySelector('input')!;
    const note = wrap.querySelector('[role=status]')!;

    const box = wrap.querySelector<HTMLElement>('.pmd-font-name-box')!;
    expect(box.hidden).toBe(true);
    pick(select, '__pmd_other_font__');
    expect(box.hidden).toBe(false);
    expect(store.bodyFont).toBe('Times New Roman');

    input.value = '"Made Up", serif';
    input.dispatchEvent(new Event('change'));
    expect(store.bodyFont).toBe('Made Up serif');
    expect(note.textContent).toContain('not found');

    input.value = 'Real Font';
    input.dispatchEvent(new Event('change'));
    expect(store.bodyFont).toBe('Real Font');
    expect(note.textContent).toBe('');

    pick(select, 'Arial');
    expect(store.bodyFont).toBe('Arial');
    expect(box.hidden).toBe(true);
  });
});

describe('matchFontFamilies', () => {
  const fams = ['Arial', 'Arial Narrow', 'Baskerville', 'Garamond', 'Marker Felt', 'Narkisim'];

  it('returns everything for an empty query', () => {
    expect(matchFontFamilies(fams, '  ')).toEqual(fams);
  });

  it('puts names that start with the text before names that contain it', () => {
    expect(matchFontFamilies(fams, 'nar')).toEqual(['Narkisim', 'Arial Narrow']);
  });

  it('ignores case and surrounding spaces', () => {
    expect(matchFontFamilies(fams, ' ARIAL ')).toEqual(['Arial', 'Arial Narrow']);
  });

  it('returns nothing when nothing matches', () => {
    expect(matchFontFamilies(fams, 'zzz')).toEqual([]);
  });
});

describe('installed-font suggestions', () => {
  const MANY = Array.from({ length: 200 }, (_, i) => `Family ${String(i).padStart(3, '0')}`);
  let wrap: HTMLElement;
  let select: HTMLSelectElement;
  let input: HTMLInputElement;
  let list: HTMLElement;

  async function open(families: string[]): Promise<void> {
    (window as unknown as { queryLocalFonts?: unknown }).queryLocalFonts = () =>
      // One entry per face: duplicates must collapse to one family.
      Promise.resolve(families.flatMap((family) => [{ family }, { family }]));
    wrap = document.createElement('div');
    document.body.appendChild(wrap);
    select = document.createElement('select');
    for (const v of ['Arial', '__pmd_other_font__']) select.append(new Option(v, v));
    attachCustomFontInput(wrap, select, 'bodyFont');
    input = wrap.querySelector('input')!;
    list = wrap.querySelector<HTMLElement>('[role=listbox]')!;
    pick(select, '__pmd_other_font__');
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  }

  function typeText(text: string): void {
    input.value = text;
    input.dispatchEvent(new Event('input'));
  }

  function key(k: string): void {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  }

  const rows = (): string[] =>
    [...list.querySelectorAll('.pmd-font-suggest-item')].map((r) => r.textContent ?? '');

  beforeEach(() => {
    resetLocalFontCacheForTests();
    store.bodyFont = 'Times New Roman';
  });
  afterEach(() => {
    wrap?.remove();
    delete (window as unknown as { queryLocalFonts?: unknown }).queryLocalFonts;
  });

  it('is our own listbox, not a native datalist', async () => {
    await open(['Futura', 'Menlo']);
    expect(wrap.querySelector('datalist')).toBeNull();
    expect(input.getAttribute('list')).toBeNull();
    expect(input.getAttribute('role')).toBe('combobox');
    expect(input.getAttribute('aria-controls')).toBe(list.id);
  });

  it('filters as you type, one row per family', async () => {
    await open(['Futura', 'Menlo', 'Monaco']);
    typeText('m');
    expect(list.hidden).toBe(false);
    expect(rows()).toEqual(['Menlo', 'Monaco']);
    typeText('mon');
    expect(rows()).toEqual(['Monaco']);
  });

  it('lists every match, however many, with no cutoff', async () => {
    await open(MANY);
    // Straight away, before any typing — the field holds the current
    // font's name, which is not treated as a search.
    expect(input.value).toBe('Times New Roman');
    expect(list.hidden).toBe(false);
    expect(rows().length).toBe(MANY.length);
    typeText('family');
    expect(rows().length).toBe(MANY.length);
    expect(list.textContent).not.toMatch(/keep typing/i);
    typeText('family 19');
    expect(rows().length).toBe(10);
  });

  it('closes when nothing matches or the text is already the only match', async () => {
    await open(['Futura', 'Menlo']);
    typeText('zzz');
    expect(list.hidden).toBe(true);
    typeText('futura');
    expect(list.hidden).toBe(true);
  });

  it('clicking a suggestion fills the field, saves it and closes the list', async () => {
    await open(['Futura', 'Menlo']);
    typeText('me');
    const row = list.querySelector<HTMLElement>('.pmd-font-suggest-item')!;
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    row.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true); // focus stays in the field
    expect(input.value).toBe('Menlo');
    expect(store.bodyFont).toBe('Menlo');
    expect(list.hidden).toBe(true);
  });

  it('arrow keys move through the list and Enter takes the highlighted font', async () => {
    await open(['Futura', 'Menlo', 'Monaco']);
    typeText('m');
    key('ArrowDown');
    key('ArrowDown');
    expect(list.querySelector('.pmd-font-suggest-active')?.textContent).toBe('Monaco');
    key('ArrowUp');
    expect(list.querySelector('.pmd-font-suggest-active')?.textContent).toBe('Menlo');
    key('Enter');
    expect(store.bodyFont).toBe('Menlo');
    expect(list.hidden).toBe(true);
  });

  it('Enter with nothing highlighted saves exactly what was typed', async () => {
    await open(['Futura', 'Menlo']);
    typeText('Men');
    key('Enter');
    expect(store.bodyFont).toBe('Men');
  });

  it('Escape closes the suggestions without leaving the dialog', async () => {
    await open(['Futura', 'Menlo']);
    typeText('m');
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    input.dispatchEvent(esc);
    expect(list.hidden).toBe(true);
    expect(esc.defaultPrevented).toBe(true);
  });

  it('still works as a plain text field when fonts cannot be listed', async () => {
    await open([]);
    typeText('Anything');
    expect(list.hidden).toBe(true);
    input.dispatchEvent(new Event('change'));
    expect(store.bodyFont).toBe('Anything');
  });
});

describe('clear (×) button', () => {
  function setup(): { wrap: HTMLElement; select: HTMLSelectElement; input: HTMLInputElement; clear: HTMLButtonElement; list: HTMLElement } {
    resetLocalFontCacheForTests();
    (window as unknown as { queryLocalFonts?: unknown }).queryLocalFonts = () =>
      Promise.resolve([{ family: 'Futura' }, { family: 'Menlo' }]);
    const wrap = document.createElement('div');
    document.body.appendChild(wrap);
    const select = document.createElement('select');
    for (const v of ['Arial', '__pmd_other_font__']) select.append(new Option(v, v));
    attachCustomFontInput(wrap, select, 'bodyFont');
    return {
      wrap,
      select,
      input: wrap.querySelector('input')!,
      clear: wrap.querySelector<HTMLButtonElement>('.pmd-font-name-clear')!,
      list: wrap.querySelector<HTMLElement>('[role=listbox]')!,
    };
  }

  afterEach(() => {
    document.body.replaceChildren();
    delete (window as unknown as { queryLocalFonts?: unknown }).queryLocalFonts;
  });

  it('shows only while the box has text', () => {
    store.bodyFont = 'Times New Roman';
    const { select, input, clear } = setup();
    pick(select, '__pmd_other_font__');
    expect(clear.hidden).toBe(false); // prefilled with the current font
    input.value = '';
    input.dispatchEvent(new Event('input'));
    expect(clear.hidden).toBe(true);
    input.value = 'M';
    input.dispatchEvent(new Event('input'));
    expect(clear.hidden).toBe(false);
  });

  it('empties the box, keeps the cursor in it, and leaves the saved font alone', async () => {
    store.bodyFont = 'Times New Roman';
    const { select, input, clear, list } = setup();
    pick(select, '__pmd_other_font__');
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    clear.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    clear.click();
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
    expect(clear.hidden).toBe(true);
    expect(store.bodyFont).toBe('Times New Roman');
    // The whole list is offered again.
    expect(list.hidden).toBe(false);
    expect(list.querySelectorAll('.pmd-font-suggest-item').length).toBe(2);
  });
});

describe('picker and text box stay in step with the saved font', () => {
  function build(current: string): {
    select: HTMLSelectElement;
    box: HTMLElement;
    input: HTMLInputElement;
    note: HTMLElement;
    custom: ReturnType<typeof attachCustomFontInput>;
    populate: () => void;
  } {
    store.bodyFont = current;
    const wrap = document.createElement('div');
    document.body.appendChild(wrap);
    const select = document.createElement('select');
    const custom = attachCustomFontInput(wrap, select, 'bodyFont');
    // Mirrors the picker's populate in settings-ui.ts.
    const populate = (): void => {
      select.innerHTML = '';
      for (const v of ['Arial', 'Real Font']) {
        const o = new Option(v, v);
        if (v === store.bodyFont) o.selected = true;
        select.append(o);
      }
      const other = new Option('Other font...', '__pmd_other_font__');
      const listed = [...select.options].some((o) => o.value === store.bodyFont);
      if (custom.otherActive() || !listed) other.selected = true;
      select.append(other);
    };
    populate();
    custom.sync();
    return {
      select,
      box: wrap.querySelector<HTMLElement>('.pmd-font-name-box')!,
      input: wrap.querySelector('input')!,
      note: wrap.querySelector<HTMLElement>('[role=status]')!,
      custom,
      populate,
    };
  }

  afterEach(() => document.body.replaceChildren());

  it('a listed font: the picker shows it and the text box stays hidden', () => {
    const { select, box, custom } = build('Arial');
    expect(select.value).toBe('Arial');
    expect(box.hidden).toBe(true);
    expect(custom.otherActive()).toBe(false);
    expect(custom.inSync()).toBe(true);
  });

  it('an unlisted font: the picker shows "Other font..." and the box holds the name', () => {
    const { select, box, input, custom } = build('Futura');
    expect(select.value).toBe('__pmd_other_font__');
    expect([...select.options].map((o) => o.value)).not.toContain('Futura');
    expect(box.hidden).toBe(false);
    expect(input.value).toBe('Futura');
    expect(custom.otherActive()).toBe(true);
    expect(custom.inSync()).toBe(true);
  });

  it('an unlisted font that is not installed gets the not-found note on load', () => {
    expect(build('Futura').note.textContent).toContain('not found');
    document.body.replaceChildren();
    expect(build('Arial').note.textContent).toBe('');
  });

  it('follows a change made elsewhere, in both directions', () => {
    const { select, box, input, custom, populate } = build('Arial');
    store.bodyFont = 'Futura'; // e.g. changed in another window
    expect(custom.inSync()).toBe(false);
    populate();
    custom.sync();
    expect(select.value).toBe('__pmd_other_font__');
    expect(box.hidden).toBe(false);
    expect(input.value).toBe('Futura');
    expect(custom.inSync()).toBe(true);
  });

  it('stays on "Other font..." after the user picks it, even with a listed font saved', () => {
    const { select, box, input, custom, populate } = build('Arial');
    pick(select, '__pmd_other_font__');
    expect(custom.otherActive()).toBe(true);
    populate(); // an unrelated settings change rebuilds the picker
    custom.sync();
    expect(select.value).toBe('__pmd_other_font__');
    expect(box.hidden).toBe(false);
    expect(input.value).toBe('Arial');
    pick(select, 'Real Font');
    expect(custom.otherActive()).toBe(false);
    expect(box.hidden).toBe(true);
  });

  it('never rewrites the box while the user is typing in it', () => {
    const { select, input, custom, populate } = build('Arial');
    pick(select, '__pmd_other_font__');
    input.focus();
    input.value = 'Fut';
    expect(custom.inSync()).toBe(true); // mid-typing counts as in step
    populate();
    custom.sync();
    expect(input.value).toBe('Fut');
  });
});
