// @vitest-environment jsdom
/**
 * The notes box's resize grip (notes-resize.ts): at the top-right of the
 * notes area; dragging UP makes the box taller.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { attachNotesResize } from '../../src/editor/notes-resize.js';

function setup(key = 'k'): { label: HTMLElement; box: HTMLTextAreaElement; grip: HTMLElement } {
  const label = document.createElement('label');
  const box = document.createElement('textarea');
  document.body.append(label, box);
  // jsdom lays nothing out: give the box a height to start from.
  box.getBoundingClientRect = () => ({ height: 80 }) as DOMRect;
  const grip = attachNotesResize(label, box, key);
  return { label, box, grip };
}
function drag(grip: HTMLElement, fromY: number, toY: number): void {
  grip.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientY: fromY, button: 0 }));
  document.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientY: toY }));
  document.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientY: toY }));
}

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
  Object.defineProperty(window, 'innerHeight', { value: 1000, configurable: true });
});

describe('notes box resize grip', () => {
  it('sits in the notes area\'s heading row, and the box\'s own bottom-right grip is off', () => {
    const { label, box, grip } = setup();
    expect(grip.parentElement).toBe(label);
    expect(label.lastElementChild).toBe(grip);
    expect(box.style.resize).toBe('none');
  });

  it('dragging up makes the box taller; dragging down makes it shorter', () => {
    const { box, grip } = setup();
    drag(grip, 500, 400); // up 100
    expect(box.style.height).toBe('180px');
    box.getBoundingClientRect = () => ({ height: 180 }) as DOMRect;
    drag(grip, 400, 460); // down 60
    expect(box.style.height).toBe('120px');
  });

  it('keeps within a minimum and 60% of the window', () => {
    const { box, grip } = setup();
    drag(grip, 500, 900); // far down
    expect(box.style.height).toBe('52px');
    drag(grip, 900, -5000); // far up
    expect(box.style.height).toBe('600px');
  });

  it('remembers the height for the next box with the same key', () => {
    const first = setup('inbox');
    drag(first.grip, 500, 380);
    expect(first.box.style.height).toBe('200px');
    const again = setup('inbox');
    expect(again.box.style.height).toBe('200px');
    const other = setup('quick-cards');
    expect(other.box.style.height).toBe('');
  });
});
