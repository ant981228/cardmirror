// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildAppThemePicker } from '../../src/editor/app-theme-picker.js';
import { APP_THEME_PRESET_PAGES, type AppTheme } from '../../src/editor/app-theme.js';

function mount(initial: AppTheme) {
  let theme = initial;
  const listeners = new Set<() => void>();
  const picker = buildAppThemePicker({
    get: () => theme,
    set: (next) => {
      theme = next;
      for (const l of listeners) l();
    },
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  });
  document.body.appendChild(picker.el);
  const q = <T extends Element>(sel: string) => picker.el.querySelector<T>(sel)!;
  const all = <T extends Element>(sel: string) => [...picker.el.querySelectorAll<T>(sel)];
  const steps = all<HTMLButtonElement>('.pmd-app-theme-step');
  return {
    picker,
    theme: () => theme,
    listeners,
    minus: steps[0]!,
    plus: steps[1]!,
    reset: q<HTMLButtonElement>('.pmd-app-theme-reset'),
    intensity: q<HTMLInputElement>('.pmd-app-theme-intensity input'),
    handles: () => all<HTMLButtonElement>('.pmd-app-theme-handle'),
    swatches: () => all<HTMLButtonElement>('.pmd-app-theme-swatch'),
    pages: all<HTMLButtonElement>('.pmd-app-theme-page'),
    pageLabel: q<HTMLElement>('.pmd-app-theme-page-label'),
    count: q<HTMLElement>('.pmd-app-theme-count'),
    hint: q<HTMLElement>('.pmd-app-theme-hint'),
    plane: q<HTMLElement>('.pmd-app-theme-plane'),
    field: q<HTMLElement>('.pmd-app-theme-field'),
  };
}

beforeEach(() => {
  document.body.replaceChildren();
});

describe('theme colors picker', () => {
  it('with no colors shows the hint and disables remove, reset and intensity', () => {
    const p = mount({ colors: [], intensity: 0.5, grain: 0 });
    expect(p.handles()).toHaveLength(0);
    expect(p.hint.hidden).toBe(false);
    // The hint sits under the field, not on its dots.
    expect(p.field.contains(p.hint)).toBe(false);
    expect(p.minus.disabled).toBe(true);
    expect(p.reset.disabled).toBe(true);
    expect(p.intensity.disabled).toBe(true);
    expect(p.plus.disabled).toBe(false);
    expect(p.count.textContent).toBe('Built-in colors');
  });

  it('adds linked colors up to three, removes the last, and resets to none', () => {
    const p = mount({ colors: [{ h: 100, c: 0.8 }], intensity: 0.5, grain: 0 });
    p.plus.click();
    expect(p.theme().colors).toEqual([{ h: 100, c: 0.8 }, { h: 135, c: 0.8 }]);
    p.plus.click();
    expect(p.theme().colors).toHaveLength(3);
    expect(p.plus.disabled).toBe(true);
    expect(p.handles()).toHaveLength(3);
    expect(p.handles().map((h) => h.dataset['primary'])).toEqual(['true', 'false', 'false']);
    p.minus.click();
    expect(p.theme().colors).toHaveLength(2);
    p.reset.click();
    expect(p.theme()).toEqual({ colors: [], intensity: 0.5, grain: 0 });
    expect(p.handles()).toHaveLength(0);
  });

  it('places each handle by hue across and vividness up', () => {
    const p = mount({ colors: [{ h: 90, c: 0.75 }], intensity: 0.5, grain: 0 });
    const h = p.handles()[0]!;
    expect(h.style.left).toBe('25%');
    expect(h.style.top).toBe('25%');
    expect(h.getAttribute('aria-label')).toContain('hue 90°, vividness 75%');
  });

  it('a preset replaces the colors and keeps the intensity; paging wraps', () => {
    const p = mount({ colors: [], intensity: 0.3, grain: 0 });
    expect(p.swatches()).toHaveLength(9);
    p.swatches()[3]!.click();
    expect(p.theme()).toEqual({ colors: APP_THEME_PRESET_PAGES[0]!.presets[3]!.colors, intensity: 0.3, grain: 0 });
    expect(p.swatches()[3]!.getAttribute('aria-pressed')).toBe('true');
    expect(p.theme().colors).not.toBe(APP_THEME_PRESET_PAGES[0]!.presets[3]!.colors);
    p.pages[0]!.click();
    expect(p.pageLabel.textContent).toBe(APP_THEME_PRESET_PAGES[APP_THEME_PRESET_PAGES.length - 1]!.label);
    p.pages[1]!.click();
    expect(p.pageLabel.textContent).toBe(APP_THEME_PRESET_PAGES[0]!.label);
  });

  it('a trio preset sets three colors, with the first one selected', () => {
    const p = mount({ colors: [], intensity: 0.5, grain: 0 });
    p.pages[1]!.click();
    p.pages[1]!.click();
    expect(p.pageLabel.textContent).toBe('Trios');
    p.swatches()[0]!.click();
    expect(p.theme().colors).toEqual(APP_THEME_PRESET_PAGES[2]!.presets[0]!.colors);
    expect(p.handles()).toHaveLength(3);
    expect(p.plus.disabled).toBe(true);
    expect(p.handles().map((h) => h.dataset['selected'])).toEqual(['true', 'false', 'false']);
    expect(p.swatches()[0]!.style.background).toContain('linear-gradient');
  });

  it('opens on the preset page that holds the current colors', () => {
    const pairs = APP_THEME_PRESET_PAGES[1]!;
    const p = mount({ colors: pairs.presets[2]!.colors, intensity: 0.5, grain: 0 });
    expect(p.pageLabel.textContent).toBe(pairs.label);
  });

  it('the intensity slider writes 0–1 and keeps the colors', () => {
    const p = mount({ colors: [{ h: 10, c: 1 }], intensity: 0.5, grain: 0 });
    p.intensity.value = '80';
    p.intensity.dispatchEvent(new Event('input'));
    expect(p.theme()).toEqual({ colors: [{ h: 10, c: 1 }], intensity: 0.8, grain: 0 });
  });

  it('the grain slider writes 0–1, keeps everything else, and survives a preset', () => {
    const p = mount({ colors: [{ h: 10, c: 1 }], intensity: 0.5, grain: 0 });
    const grain = p.picker.el.querySelector<HTMLInputElement>('.pmd-app-theme-grain input')!;
    grain.value = '40';
    grain.dispatchEvent(new Event('input'));
    expect(p.theme()).toEqual({ colors: [{ h: 10, c: 1 }], intensity: 0.5, grain: 0.4 });
    p.swatches()[0]!.click();
    expect(p.theme().grain).toBe(0.4);
    p.reset.click();
    expect(p.theme()).toEqual({ colors: [], intensity: 0.5, grain: 0.4 });
    expect(grain.disabled).toBe(true);
  });

  it('the depth slider sets the depth of the selected color only', () => {
    const p = mount({ colors: [{ h: 10, c: 1 }, { h: 45, c: 1 }], intensity: 0.5, grain: 0 });
    const depth = p.picker.el.querySelector<HTMLInputElement>('.pmd-app-theme-depth input')!;
    const label = p.picker.el.querySelector<HTMLElement>('.pmd-app-theme-depth span')!;
    const drag = (value: string) => {
      depth.value = value;
      depth.dispatchEvent(new Event('input'));
    };
    // The first color is selected to start with; the slider shows the standard depth.
    expect(label.textContent).toBe('Depth (color 1)');
    expect(depth.value).toBe('24');
    drag('100');
    expect(p.theme().colors).toEqual([{ h: 10, c: 1, l: 0.3 }, { h: 45, c: 1 }]);
    // Focusing the second color selects it; its own depth shows and changes.
    p.handles()[1]!.dispatchEvent(new FocusEvent('focus'));
    expect(label.textContent).toBe('Depth (color 2)');
    expect(p.handles().map((h) => h.dataset['selected'])).toEqual(['false', 'true']);
    expect(depth.value).toBe('24');
    drag('0');
    expect(p.theme().colors).toEqual([{ h: 10, c: 1, l: 0.3 }, { h: 45, c: 1, l: 0.85 }]);
    // Back at standard, the depth is dropped.
    drag('24');
    expect(p.theme().colors[1]).toEqual({ h: 45, c: 1 });
    // An added color is selected and inherits the depth of the one before it.
    p.handles()[0]!.dispatchEvent(new FocusEvent('focus'));
    p.minus.click();
    p.plus.click();
    expect(label.textContent).toBe('Depth (color 2)');
    expect(p.theme().colors[1]).toEqual({ h: 45, c: 1, l: 0.3 });
    // One color: no selection ring and a plain label; none: disabled.
    p.minus.click();
    expect(label.textContent).toBe('Depth');
    expect(p.handles()[0]!.dataset['selected']).toBe('false');
    p.reset.click();
    expect(depth.disabled).toBe(true);
  });

  it('a preset starts at the standard depth, and a stored depth shows on the slider', () => {
    const p = mount({ colors: [{ h: 157, c: 1, l: 0.46 }], intensity: 0.5, grain: 0 });
    const depth = p.picker.el.querySelector<HTMLInputElement>('.pmd-app-theme-depth input')!;
    expect(depth.value).toBe('71');
    // A deepened color is no longer the preset it came from.
    expect(p.swatches()[3]!.getAttribute('aria-pressed')).toBe('false');
    p.swatches()[3]!.click();
    expect(p.theme().colors).toEqual([{ h: 157, c: 1 }]);
    expect(depth.value).toBe('24');
    expect(p.swatches()[3]!.getAttribute('aria-pressed')).toBe('true');
  });

  it('arrow keys move the focused color; the first carries the others', () => {
    const p = mount({ colors: [{ h: 100, c: 0.5 }, { h: 135, c: 0.5 }], intensity: 0.5, grain: 0 });
    const key = (i: number, k: string, shiftKey = false) =>
      p.handles()[i]!.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true, cancelable: true }));
    key(0, 'ArrowRight');
    expect(p.theme().colors).toEqual([{ h: 105, c: 0.5 }, { h: 140, c: 0.5 }]);
    key(1, 'ArrowUp');
    expect(p.theme().colors[0]).toEqual({ h: 105, c: 0.5 });
    expect(p.theme().colors[1]!.c).toBeCloseTo(0.55);
    key(1, 'ArrowLeft', true);
    expect(p.theme().colors[1]!.h).toBe(139);
  });

  it('a press on the empty field picks the first color there, and a drag follows once a frame', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn));
    vi.stubGlobal('cancelAnimationFrame', () => {
      frames.length = 0;
    });
    const tick = () => frames.splice(0).forEach((fn) => fn(0));
    const p = mount({ colors: [], intensity: 0.5, grain: 0 });
    p.plane.getBoundingClientRect = () =>
      ({ left: 100, top: 50, width: 200, height: 100, right: 300, bottom: 150, x: 100, y: 50, toJSON() {} }) as DOMRect;
    const at = (type: string, clientX: number, clientY: number) =>
      p.field.dispatchEvent(new MouseEvent(type, { clientX, clientY, button: 0, bubbles: true, cancelable: true }));
    at('pointerdown', 200, 75);
    expect(p.theme().colors).toEqual([]);
    tick();
    expect(p.theme().colors).toEqual([{ h: 180, c: 0.75 }]);
    // Two moves inside one frame write once, with the later position.
    // The right edge stops short of 360 so the handle cannot wrap to
    // the left.
    at('pointermove', 250, 100);
    at('pointermove', 999, 150);
    expect(frames).toHaveLength(1);
    tick();
    expect(p.theme().colors).toEqual([{ h: 359.9, c: 0 }]);
    // Releasing writes a move still waiting for its frame, then stops
    // following the pointer.
    at('pointermove', 100, 50);
    at('pointerup', 100, 50);
    expect(p.theme().colors).toEqual([{ h: 0, c: 1 }]);
    at('pointermove', 200, 100);
    tick();
    expect(p.theme().colors).toEqual([{ h: 0, c: 1 }]);
    vi.unstubAllGlobals();
  });

  it('destroy drops the settings subscription', () => {
    const p = mount({ colors: [], intensity: 0.5, grain: 0 });
    expect(p.listeners.size).toBe(1);
    p.picker.destroy();
    expect(p.listeners.size).toBe(0);
  });
});
