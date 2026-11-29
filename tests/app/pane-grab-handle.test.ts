// @vitest-environment jsdom
/**
 * The grab handle on a pane's strip (three-pane workspace): click for a
 * picker of the three slots, or drag the document onto a picker cell or
 * onto another pane that is showing. Whole app on a fake disk.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { bootApp, sampleDoc, type App } from './_harness.js';

let app: App;

/** Which slots show a pane, and the name on each strip. */
const shown = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const pane of document.querySelectorAll<HTMLElement>('.pmd-pane')) {
    if (pane.hidden) continue;
    out[pane.dataset['slot']!] = pane.querySelector('.pmd-pane-chip-name')?.textContent ?? '';
  }
  return out;
};
const pane = (slot: string): HTMLElement => document.querySelector<HTMLElement>(`.pmd-pane[data-slot="${slot}"]`)!;
const handle = (slot: string): HTMLElement => pane(slot).querySelector<HTMLElement>('.pmd-pane-chip-grab')!;
const picker = (): HTMLElement | null => document.querySelector('.pmd-slot-picker');
const cell = (slot: string): HTMLButtonElement => picker()!.querySelector<HTMLButtonElement>(`[data-slot="${slot}"]`)!;
/** A pointer event at (x, y) on `el` (jsdom has no PointerEvent). */
function pointer(type: string, el: Element, x = 0, y = 0): void {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  el.dispatchEvent(e);
}
const press = (slot: string): void => pointer('pointerdown', handle(slot), 100, 10);
const click = (slot: string): void => {
  press(slot);
  pointer('pointerup', handle(slot), 100, 10);
};

beforeAll(async () => {
  app = await bootApp({
    settings: { multiDocWorkspace: true },
    open: { path: '/docs/Alpha.cmir', doc: sampleDoc('alpha'), docId: 'a' },
  });
  await app.until(() => shown()['slot1'] === 'Alpha.cmir', 'the document in slot 1');
}, 60_000);

describe('pane grab handle', () => {
  it('sits between the slot number and the expand button', () => {
    const strip = [...pane('slot1').querySelector('.pmd-pane-chip')!.children].map((c) => c.className.split(' ')[0]);
    const at = strip.indexOf('pmd-pane-chip-grab');
    expect(strip[at - 1]).toBe('pmd-pane-chip-slot-num');
    expect(strip[at + 1]).toBe('pmd-pane-chip-expand');
  });

  it('a click opens the picker: three slots, the current one not a destination', () => {
    click('slot1');
    expect(picker()).not.toBeNull();
    expect([...picker()!.querySelectorAll('.pmd-slot-picker-cell')].map((c) => c.textContent)).toEqual(['1', '2', '3']);
    expect(cell('slot1').disabled).toBe(true);
    expect(cell('slot2').disabled).toBe(false);
    // A second click on the handle closes it.
    click('slot1');
    expect(picker()).toBeNull();
  });

  it('clicking a slot in the picker moves the document there', () => {
    click('slot1');
    cell('slot3').click();
    expect(picker()).toBeNull();
    expect(shown()).toEqual({ slot3: 'Alpha.cmir' });
  });

  it('Escape and a click elsewhere close the picker without moving anything', () => {
    click('slot3');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(picker()).toBeNull();
    click('slot3');
    pointer('pointerdown', document.body);
    expect(picker()).toBeNull();
    expect(shown()).toEqual({ slot3: 'Alpha.cmir' });
  });

  it('dragging opens the picker, lights up the cell under the pointer, and drops there', () => {
    press('slot3');
    expect(picker()).toBeNull(); // not until the pointer has moved
    pointer('pointermove', handle('slot3'), 102, 11); // a wobble, not a drag
    expect(picker()).toBeNull();
    pointer('pointermove', handle('slot3'), 120, 30);
    expect(picker()).not.toBeNull();
    expect(document.querySelector('.pmd-pane-grab-ghost')!.textContent).toBe('Alpha.cmir');
    pointer('pointermove', cell('slot2'), 130, 40);
    expect(cell('slot2').classList.contains('pmd-slot-picker-over')).toBe(true);
    pointer('pointermove', cell('slot1'), 110, 40);
    expect(cell('slot2').classList.contains('pmd-slot-picker-over')).toBe(false);
    expect(cell('slot1').classList.contains('pmd-slot-picker-over')).toBe(true);
    pointer('pointerup', cell('slot1'), 110, 40);
    expect(picker()).toBeNull();
    expect(document.querySelector('.pmd-pane-grab-ghost')).toBeNull();
    expect(shown()).toEqual({ slot1: 'Alpha.cmir' });
  });

  it('dropping on another pane that is showing moves the document into it, and the pane lights up first', async () => {
    // Something in slot 2 to drop onto: a second view of the document.
    app.mod.runRibbon('newWindow');
    await app.until(() => app.dialog() !== null, 'the which-pane prompt');
    app.clickDialog('Slot 2');
    await app.until(() => Object.keys(shown()).length === 2, 'two panes showing');
    expect(Object.keys(shown())).toEqual(['slot1', 'slot2']);

    press('slot1');
    pointer('pointermove', handle('slot1'), 140, 60);
    const editor2 = pane('slot2').querySelector('.ProseMirror')!;
    pointer('pointermove', editor2, 400, 300);
    expect(pane('slot2').classList.contains('pmd-pane-drop-target')).toBe(true);
    expect(cell('slot2').classList.contains('pmd-slot-picker-over')).toBe(true);
    // Back over its own pane: nothing is a target.
    pointer('pointermove', pane('slot1').querySelector('.ProseMirror')!, 50, 300);
    expect(pane('slot2').classList.contains('pmd-pane-drop-target')).toBe(false);
    pointer('pointermove', editor2, 400, 300);
    pointer('pointerup', editor2, 400, 300);
    expect(pane('slot2').classList.contains('pmd-pane-drop-target')).toBe(false);
    // Both are in slot 2 now (the moved one on top); slot 1 is empty.
    expect(Object.keys(shown())).toEqual(['slot2']);
  });

  it('a slot\'s outline section is a drop target for that slot', () => {
    // Put one view back in slot 1 so there are two slots showing.
    click('slot2');
    cell('slot1').click();
    expect(Object.keys(shown())).toEqual(['slot1', 'slot2']);
    const nav = (slot: string): HTMLElement =>
      document.querySelector<HTMLElement>(`.pmd-multi-nav-section[data-slot="${slot}"]`)!;
    press('slot1');
    pointer('pointermove', handle('slot1'), 140, 60);
    pointer('pointermove', nav('slot2'), 40, 400);
    expect(nav('slot2').classList.contains('pmd-pane-drop-target')).toBe(true);
    expect(pane('slot2').classList.contains('pmd-pane-drop-target')).toBe(true);
    expect(cell('slot2').classList.contains('pmd-slot-picker-over')).toBe(true);
    // Its own outline section is not a target.
    pointer('pointermove', nav('slot1'), 40, 200);
    expect(nav('slot2').classList.contains('pmd-pane-drop-target')).toBe(false);
    pointer('pointermove', nav('slot2'), 40, 400);
    pointer('pointerup', nav('slot2'), 40, 400);
    expect(nav('slot2').classList.contains('pmd-pane-drop-target')).toBe(false);
    expect(Object.keys(shown())).toEqual(['slot2']);
  });

  it('Escape during a drag cancels it', () => {
    press('slot2');
    pointer('pointermove', handle('slot2'), 160, 60);
    expect(picker()).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(picker()).toBeNull();
    pointer('pointerup', document.body, 160, 60);
    expect(Object.keys(shown())).toEqual(['slot2']);
  });

  it('the keyboard opens the picker too', () => {
    handle('slot2').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    expect(picker()).not.toBeNull();
    cell('slot1').click();
    expect(Object.keys(shown())).toEqual(['slot1', 'slot2']);
  });
});
