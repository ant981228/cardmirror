// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { customTitleBarAvailable, initTitleBar, titleBarOverlayColors } from '../../src/editor/title-bar.js';

function setOverlay(visible: boolean | undefined): void {
  Object.defineProperty(navigator, 'windowControlsOverlay', {
    configurable: true,
    value: visible === undefined ? undefined : { visible },
  });
}

beforeEach(() => {
  document.head.innerHTML = '<title>CardMirror</title>';
  document.body.replaceChildren();
  document.documentElement.className = '';
});
afterEach(() => setOverlay(undefined));

describe('custom title bar', () => {
  it('mounts nothing where the window buttons are not drawn over the page', () => {
    setOverlay(undefined);
    expect(customTitleBarAvailable()).toBe(false);
    expect(initTitleBar(null)).toBeNull();
    setOverlay(false);
    expect(initTitleBar(null)).toBeNull();
    expect(document.querySelector('#title-bar')).toBeNull();
    expect(document.documentElement.classList.contains('pmd-custom-titlebar')).toBe(false);
  });

  it('mounts the strip, marks the root, and shows the document title', async () => {
    setOverlay(true);
    const bar = initTitleBar(null)!;
    expect(bar.id).toBe('title-bar');
    expect(bar.parentElement).toBe(document.body);
    expect(document.documentElement.classList.contains('pmd-custom-titlebar')).toBe(true);
    expect(bar.textContent).toBe('CardMirror');
    document.title = 'Warming.cmir — CardMirror';
    await new Promise((r) => setTimeout(r, 0));
    expect(bar.textContent).toBe('Warming.cmir — CardMirror');
  });

  it('dims the title while the window is in the background', () => {
    setOverlay(true);
    initTitleBar(null);
    const root = document.documentElement;
    window.dispatchEvent(new Event('blur'));
    expect(root.classList.contains('pmd-window-inactive')).toBe(true);
    window.dispatchEvent(new Event('focus'));
    expect(root.classList.contains('pmd-window-inactive')).toBe(false);
  });

  it('follows full screen from the host: the state at start, then changes', async () => {
    setOverlay(true);
    let handler: ((fullScreen: boolean) => void) | null = null;
    initTitleBar({
      isFullScreen: async () => true,
      onFullScreenChanged: (h) => {
        handler = h;
        return () => {};
      },
    });
    const root = document.documentElement;
    await new Promise((r) => setTimeout(r, 0));
    expect(root.classList.contains('pmd-fullscreen')).toBe(true);
    handler!(false);
    expect(root.classList.contains('pmd-fullscreen')).toBe(false);
    handler!(true);
    expect(root.classList.contains('pmd-fullscreen')).toBe(true);
  });

  it('works against a host without the full-screen calls', () => {
    setOverlay(true);
    expect(initTitleBar({})).not.toBeNull();
    expect(document.documentElement.classList.contains('pmd-fullscreen')).toBe(false);
  });
});

describe('titleBarOverlayColors', () => {
  it('uses the surface and text colors when the theme has no fade', () => {
    expect(titleBarOverlayColors(' #f3f3f3', ' #222 ', null)).toEqual({ color: '#f3f3f3', symbolColor: '#222' });
  });
  it('uses the last stop of the fade, which is what the strip shows under the buttons', () => {
    expect(
      titleBarOverlayColors('#d3ebd7', '#102a1c', 'linear-gradient(90deg, #d3ebd7, #cfe0ff, #e8d6ff)'),
    ).toEqual({ color: '#e8d6ff', symbolColor: '#102a1c' });
  });
});
