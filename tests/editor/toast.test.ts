// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { showToast } from '../../src/editor/toast.js';

function rect(top: number, height: number): DOMRect {
  return { top, bottom: top + height, left: 0, right: 0, width: 0, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
}

/** jsdom lays nothing out, so give toasts a box that follows their
 *  inline `top`. */
function layOutToasts(height = 24): () => void {
  const original = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.id === 'title-bar') return rect(0, this.hidden ? 0 : 30);
    return rect(parseFloat(this.style.top) || 0, height);
  };
  return () => {
    HTMLElement.prototype.getBoundingClientRect = original;
  };
}

function mountTitleStrip(): HTMLElement {
  const bar = document.createElement('div');
  bar.id = 'title-bar';
  document.body.appendChild(bar);
  return bar;
}

function movePointer(x: number, y: number): void {
  window.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y }));
}

describe('showToast placement', () => {
  let restore = (): void => {};
  afterEach(() => {
    restore();
    document.body.innerHTML = '';
  });

  it('spawns below the title strip when the pointer was last seen at the top edge', () => {
    restore = layOutToasts();
    mountTitleStrip();
    showToast('Copied');
    movePointer(200, 2);
    showToast('Copied');
    const tops = [...document.querySelectorAll<HTMLElement>('.pmd-toast')].map((t) => parseFloat(t.style.top));
    expect(tops).toEqual([38, 38]);
  });

  it('stays by the pointer when that is already clear of the strip', () => {
    restore = layOutToasts();
    mountTitleStrip();
    showToast('warm up the pointer tracking');
    movePointer(200, 300);
    showToast('Copied');
    const toast = [...document.querySelectorAll<HTMLElement>('.pmd-toast')].pop()!;
    expect(toast.style.top).toBe('314px');
  });

  it('has no floor beyond the margin when there is no strip, or it is hidden', () => {
    restore = layOutToasts();
    showToast('warm up the pointer tracking');
    movePointer(200, 0);
    showToast('Copied');
    expect([...document.querySelectorAll<HTMLElement>('.pmd-toast')].pop()!.style.top).toBe('14px');
    mountTitleStrip().hidden = true;
    showToast('Copied');
    expect([...document.querySelectorAll<HTMLElement>('.pmd-toast')].pop()!.style.top).toBe('14px');
  });
});
