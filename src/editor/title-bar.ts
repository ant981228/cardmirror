/**
 * The app's own title strip (desktop on macOS and Windows).
 *
 * The main process hides the system title bar but keeps the system
 * window buttons where they are, and exposes their bounds to the page
 * as the `titlebar-area-*` CSS environment values (Window Controls
 * Overlay). This module adds a strip of exactly that height across the
 * top of the window: it carries the window title, takes the app
 * theme's colors, and is the handle the window is dragged by.
 *
 * The layout below it does not know it exists. style.css adds the
 * strip's height (`--titlebar-h`) to `--ribbon-height`, which every
 * rule already uses for "where the ribbon ends", and pads the ribbon's
 * own content down by the same amount.
 *
 * Anywhere the bounds are not exposed (the web app, Linux, which
 * keeps its system title bar) nothing is mounted and `--titlebar-h`
 * stays zero.
 */

export interface TitleBarHost {
  /** Whether the window is in native full screen. */
  isFullScreen?(): Promise<boolean>;
  onFullScreenChanged?(handler: (fullScreen: boolean) => void): () => void;
}

interface WindowControlsOverlay {
  visible: boolean;
}

/** Whether the system window buttons are drawn over the page, with the
 *  title bar area ours to paint. */
export function customTitleBarAvailable(): boolean {
  const wco = (navigator as unknown as { windowControlsOverlay?: WindowControlsOverlay })
    .windowControlsOverlay;
  return wco?.visible === true;
}

/** Mount the strip if the window has no system title bar. Returns the
 *  element, or null when nothing was mounted. */
export function initTitleBar(host: TitleBarHost | null): HTMLElement | null {
  if (!customTitleBarAvailable()) return null;
  const root = document.documentElement;
  root.classList.add('pmd-custom-titlebar');

  const bar = document.createElement('div');
  bar.id = 'title-bar';
  const text = document.createElement('span');
  text.className = 'pmd-title-bar-text';
  bar.appendChild(text);
  document.body.appendChild(bar);

  // The strip shows what the system title bar showed: the document
  // title, which the app keeps current on `document.title`.
  const sync = (): void => {
    text.textContent = document.title;
  };
  sync();
  const titleEl = document.querySelector('title');
  if (titleEl) {
    new MutationObserver(sync).observe(titleEl, { childList: true, characterData: true, subtree: true });
  }

  // A system title bar dims its text while the window is in the
  // background.
  const setActive = (active: boolean): void => {
    root.classList.toggle('pmd-window-inactive', !active);
  };
  window.addEventListener('focus', () => setActive(true));
  window.addEventListener('blur', () => setActive(false));
  setActive(document.hasFocus());

  // In full screen the system hides its title bar; so does the strip.
  const setFullScreen = (fullScreen: boolean): void => {
    root.classList.toggle('pmd-fullscreen', fullScreen);
  };
  host?.onFullScreenChanged?.(setFullScreen);
  void host?.isFullScreen?.().then(setFullScreen, () => {});

  return bar;
}

/** `#rgb` or `#rrggbb` as `#rrggbb00`: the same color, fully
 *  transparent. Anything else is returned unchanged. */
function transparent(color: string): string {
  const short = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/.exec(color);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}00`;
  return /^#[0-9a-fA-F]{6}$/.test(color) ? `${color}00` : color;
}

/** The colors for the system window buttons on Windows, which are
 *  drawn over the right end of the strip in a box of their own. The
 *  box is transparent, so the strip shows through it: its color fade
 *  and grain run on under the buttons instead of stopping at a flat
 *  patch. The transparent color still carries the hue the strip has
 *  there (the last stop of the theme's fade, or the plain surface), so
 *  a system that draws the box opaque anyway draws it in a matching
 *  color. The symbols take the text color. */
export function titleBarOverlayColors(
  surface: string,
  text: string,
  wash: string | null,
): { color: string; symbolColor: string } {
  const stops = wash?.match(/#[0-9a-fA-F]{6}\b/g);
  return {
    color: transparent((stops?.[stops.length - 1] ?? surface).trim()),
    symbolColor: text.trim(),
  };
}
