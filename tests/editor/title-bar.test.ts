// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
  it('makes the box behind the buttons transparent, in the surface color, with the text color for symbols', () => {
    expect(titleBarOverlayColors(' #f3f3f3', ' #222 ', null)).toEqual({ color: '#f3f3f300', symbolColor: '#222' });
    expect(titleBarOverlayColors('#abc', '#fff', null).color).toBe('#aabbcc00');
  });
  it('takes the hue from the last stop of the fade, which is what the strip shows under the buttons', () => {
    expect(
      titleBarOverlayColors('#d3ebd7', '#102a1c', 'linear-gradient(90deg, #d3ebd7, #cfe0ff, #e8d6ff)'),
    ).toEqual({ color: '#e8d6ff00', symbolColor: '#102a1c' });
  });
  it('passes a color it cannot make transparent through unchanged', () => {
    expect(titleBarOverlayColors('rgba(10, 20, 30, 0.5)', '#000', null).color).toBe('rgba(10, 20, 30, 0.5)');
  });
});

describe('full-window dialogs and the title strip', () => {
  const css = readFileSync(join(__dirname, '..', '..', 'src', 'editor', 'style.css'), 'utf8');

  /** The body of the first rule whose selector is exactly `selector`. */
  function rule(selector: string): string {
    const start = css.indexOf(`\n${selector} {`);
    expect(start, `rule ${selector}`).toBeGreaterThan(-1);
    return css.slice(start, css.indexOf('}', start));
  }

  it('the overlays they sit in start under the strip', () => {
    const shifted = /:root\.pmd-custom-titlebar\s*:is\(([^)]*)\)\s*\{\s*top: var\(--titlebar-h\);/.exec(css);
    expect(shifted).not.toBeNull();
    expect(shifted![1]).toContain('.pmd-bulk-overlay');
    expect(shifted![1]).toContain('.pmd-qc-manage');
  });

  it('the Inbox and Quick Cards windows are sized to the window less the strip', () => {
    // Sized to the whole window, they would be taller than the overlay
    // that centers them and lose their top and bottom edges.
    for (const selector of ['.pmd-bulk-dialog.pmd-inbox-dialog', '.pmd-qc-manage-inner']) {
      const heights = rule(selector).match(/^\s*(?:max-)?height:.*$/gm) ?? [];
      expect(heights.length, selector).toBeGreaterThan(0);
      for (const line of heights) expect(line, selector).toContain('100vh - var(--titlebar-h)');
    }
  });

  it('nothing else is sized to nearly the whole window without allowing for the strip', () => {
    const offenders = css
      .split('\n')
      .filter((line) => /^\s*(?:max-)?height:\s*calc\(100vh - \d+(?:px|rem)\)/.test(line));
    expect(offenders).toEqual([]);
  });
});
